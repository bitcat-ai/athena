import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import {
  Menu,
  clipboard,
  session,
  WebContentsView,
  type BrowserWindow,
  type DownloadItem,
  type WebContents,
} from 'electron';
import { WebSocket, WebSocketServer } from 'ws';
import type { BrowserChannel } from './browser-frame-session';

type Params = Record<string, any>;
type Bounds = Electron.Rectangle;
export interface BrowserLink extends BrowserChannel {
  call<T = any>(method: string, params?: Params, timeout?: number): Promise<T>;
  close(): void;
}

const webUrl = (value: string) => value === 'about:blank' || /^https?:\/\//i.test(value);
const preferences: Electron.WebPreferences = {
  partition: 'persist:athena-pages',
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  webviewTag: false,
  backgroundThrottling: false,
};

/** One visible Chromium page. The host and the executor have separate debugger sessions. */
class NativeTab extends EventEmitter implements BrowserLink {
  readonly view = new WebContentsView({ webPreferences: preferences });
  readonly contents = this.view.webContents;
  readonly id = this.contents.getOrCreateDevToolsTargetId();
  injecting = 0;

  constructor() {
    super();
    const debug = this.contents.debugger;
    debug.attach('1.3');
    debug.on('message', (_event, method, params, sessionId) => {
      if (!sessionId) this.emit(method, params);
    });
    debug.on('detach', () => this.emit('connection:closed'));
  }

  info() {
    return {
      type: 'page',
      targetId: this.id,
      title: this.contents.getTitle(),
      url: this.contents.getURL() || 'about:blank',
      attached: true,
      canAccessOpener: false,
    };
  }

  async call<T = any>(method: string, params: Params = {}, timeout = 10_000): Promise<T> {
    // Only Athena's tab strip chooses which page to display. Never activate the Mac window.
    if (method === 'Page.bringToFront') return {} as T;
    if (method === 'Emulation.setDeviceMetricsOverride') {
      const { width } = this.view.getBounds();
      if (width > 0 && params.width > width) params = { ...params, scale: width / params.width };
    }
    const input = method.startsWith('Input.');
    if (input) this.injecting++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = this.contents.debugger.sendCommand(method, params);
      return await Promise.race([
        response,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`网页响应超时：${method}`)), timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (input) this.injecting--;
    }
  }

  close() {
    this.removeAllListeners();
    if (!this.contents.isDestroyed() && this.contents.debugger.isAttached())
      this.contents.debugger.detach();
  }
}

/** No app-wide debugging port: only pages owned by this instance are available to the native daemon. */
export class NativeBrowser extends EventEmitter implements BrowserLink {
  private tabs = new Map<string, NativeTab>();
  private sockets?: WebSocketServer;
  private controller?: WebContentsView;
  private downloadDir?: string;
  private activeId = '';
  private displayed?: NativeTab;
  private trackPointer = false;
  private bounds: Bounds = { x: 0, y: 0, width: 1100, height: 760 };
  private get partition() {
    return session.fromPartition(preferences.partition!);
  }

  constructor(
    private owner: () => BrowserWindow | undefined,
    private human: (id: string, reason: string) => void,
    private pointer: (id: string, x: number, y: number, inside: boolean) => void,
    private openTab: (url: string) => void,
  ) {
    super();
  }

  async start() {
    const profile = this.partition;
    profile.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    profile.setPermissionCheckHandler(() => false);
    profile.on('will-download', this.download);
    this.controller = new WebContentsView({ webPreferences: preferences });
    await this.controller.webContents.loadURL('about:blank');
    this.controller.webContents.debugger.attach('1.3');
    const path = '/devtools/browser/' + randomUUID();
    const server = (this.sockets = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      path,
      maxPayload: 8_000_000,
      verifyClient: ({ req }: { req: IncomingMessage }) => !req.headers.origin,
    }));
    server.on('connection', (socket) => this.connectWorker(socket));
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('无法启动内置浏览器连接');
    await this.newPage();
    return 'ws://127.0.0.1:' + address.port + path;
  }

  private download = (event: Electron.Event, item: DownloadItem, contents: WebContents) => {
    const tab = [...this.tabs.values()].find((t) => t.contents === contents);
    if (!tab || !this.downloadDir) return event.preventDefault();
    const guid = randomUUID();
    item.setSavePath(join(this.downloadDir, guid));
    this.emit('Browser.downloadWillBegin', {
      guid,
      suggestedFilename: item.getFilename(),
      url: item.getURL(),
      frameId: tab.id,
    });
    item.once('done', (_event, state) => this.emit('Browser.downloadProgress', { guid, state }));
  };

  private async newPage() {
    const tab = new NativeTab();
    const wc = tab.contents;
    this.tabs.set(tab.id, tab);
    tab.view.setBounds(this.bounds);
    wc.setWindowOpenHandler(({ url }) => {
      if (webUrl(url)) this.openTab(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, url) => {
      if (!webUrl(url)) event.preventDefault();
    });
    wc.on('will-redirect', (event, url) => {
      if (!webUrl(url)) event.preventDefault();
    });
    wc.on('context-menu', (_event, params) => {
      if (this.displayed !== tab) return;
      const items: Electron.MenuItemConstructorOptions[] = [];
      if (params.linkURL && webUrl(params.linkURL))
        items.push(
          { label: '在新标签页打开', click: () => this.openTab(params.linkURL) },
          { label: '复制链接', click: () => clipboard.writeText(params.linkURL) },
        );
      if (params.isEditable)
        items.push({ label: '剪切', enabled: params.editFlags.canCut, click: () => wc.cut() });
      if (params.isEditable || params.selectionText)
        items.push({ label: '复制', enabled: params.editFlags.canCopy, click: () => wc.copy() });
      if (params.isEditable)
        items.push({
          label: '粘贴',
          enabled: params.editFlags.canPaste,
          click: () => {
            this.human(tab.id, 'text');
            wc.paste();
          },
        });
      if (!items.length)
        items.push(
          {
            label: '后退',
            enabled: wc.navigationHistory.canGoBack(),
            click: () => {
              this.human(tab.id, 'back');
              wc.navigationHistory.goBack();
            },
          },
          {
            label: '前进',
            enabled: wc.navigationHistory.canGoForward(),
            click: () => {
              this.human(tab.id, 'forward');
              wc.navigationHistory.goForward();
            },
          },
          {
            label: '重新加载',
            click: () => {
              this.human(tab.id, 'reload');
              wc.reload();
            },
          },
        );
      items.push({ label: '全选', click: () => wc.selectAll() });
      Menu.buildFromTemplate(items).popup({ window: this.owner() });
    });
    wc.on('before-mouse-event', (_event, mouse) => {
      if (tab.injecting || this.displayed !== tab) return;
      if (this.trackPointer && ['mouseMove', 'mouseDown', 'mouseLeave'].includes(mouse.type))
        this.pointer(tab.id, mouse.x, mouse.y, mouse.type !== 'mouseLeave');
      if (mouse.type === 'mouseDown') {
        // Transfer keyboard focus only on a real click in the already active window.
        if (this.owner()?.isFocused() && !wc.isFocused()) wc.focus();
        this.human(tab.id, 'mouse-down');
      }
      if (mouse.type === 'mouseWheel') this.human(tab.id, 'wheel');
    });
    wc.on('before-input-event', (event, key) => {
      if (tab.injecting || this.displayed !== tab || key.type !== 'keyDown') return;
      if (
        (key.meta || key.control) &&
        !key.alt &&
        !key.shift &&
        ['l', 'w', 't', 'n', 'b'].includes(key.key.toLowerCase())
      ) {
        event.preventDefault();
        const shell = this.owner()?.webContents;
        shell?.focus();
        shell?.sendInputEvent({
          type: 'keyDown',
          keyCode: key.key,
          modifiers: [key.meta ? 'meta' : 'control'],
        });
        return;
      }
      this.human(tab.id, 'key-down');
    });
    wc.once('destroyed', () => {
      if (this.displayed === tab) this.hide();
      if (this.tabs.delete(tab.id)) this.emit('Target.targetDestroyed', { targetId: tab.id });
    });
    await wc.loadURL('about:blank');
    const changed = () => this.emit('Target.targetInfoChanged', { targetInfo: tab.info() });
    wc.on('did-navigate', changed);
    wc.on('did-navigate-in-page', changed);
    wc.on('page-title-updated', changed);
    this.emit('Target.targetCreated', { targetInfo: tab.info() });
    return tab;
  }

  page(id: string) {
    const tab = this.tabs.get(id);
    if (!tab) throw new Error('网页已关闭');
    return tab;
  }

  activate(id: string) {
    if (id !== this.activeId) this.hide();
    this.activeId = id;
    this.page(id).view.setBounds(this.bounds);
  }

  hide() {
    const win = this.owner();
    if (win && !win.isDestroyed() && this.displayed)
      win.contentView.removeChildView(this.displayed.view);
    this.displayed = undefined;
  }

  layout(id: string, bounds?: Bounds, pointer = false) {
    const win = this.owner();
    if (id !== this.activeId || !win || win.isDestroyed()) return;
    if (!bounds) return this.hide();
    const [width, height] = win.getContentSize();
    if (
      ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger) ||
      bounds.x < 0 ||
      bounds.y < 0 ||
      bounds.width < 1 ||
      bounds.height < 1 ||
      bounds.x + bounds.width > width + 1 ||
      bounds.y + bounds.height > height + 1
    )
      return this.hide();
    const tab = this.page(id);
    this.trackPointer = pointer;
    this.bounds = bounds;
    tab.view.setBounds(bounds);
    if (tab !== this.displayed) {
      this.hide();
      win.contentView.addChildView(tab.view);
      this.displayed = tab;
    }
    return true;
  }

  async call<T = any>(method: string, params: Params = {}): Promise<T> {
    switch (method) {
      case 'Target.getTargets':
        return { targetInfos: [...this.tabs.values()].map((t) => t.info()) } as T;
      case 'Target.createTarget':
        return { targetId: (await this.newPage()).id } as T;
      case 'Target.closeTarget':
        this.page(params.targetId).contents.close({ waitForBeforeUnload: false });
        break;
      case 'Browser.setDownloadBehavior':
        this.downloadDir = params.behavior === 'allowAndName' ? params.downloadPath : undefined;
        break;
      case 'Target.setDiscoverTargets':
      case 'Browser.close':
        break;
      default:
        throw new Error('不支持的浏览器命令');
    }
    return {} as T;
  }

  private connectWorker(socket: WebSocket) {
    const debuggerApi = this.controller!.webContents.debugger;
    const sessions = new Map<string, NativeTab>();
    const send = (message: object) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    const created = (params: Params) => send({ method: 'Target.targetCreated', params });
    const changed = (params: Params) => send({ method: 'Target.targetInfoChanged', params });
    const destroyed = (params: Params) => send({ method: 'Target.targetDestroyed', params });
    const forward = (_event: Electron.Event, method: string, params: Params, sessionId: string) => {
      const tab = sessions.get(sessionId);
      if (!tab) return;
      if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe')
        sessions.set(params.sessionId, tab);
      if (method === 'Target.detachedFromTarget') sessions.delete(params.sessionId);
      send({ method, params, sessionId });
    };
    debuggerApi.on('message', forward);
    socket.on('error', () => socket.terminate());
    socket.once('close', () => {
      this.off('Target.targetCreated', created);
      this.off('Target.targetInfoChanged', changed);
      this.off('Target.targetDestroyed', destroyed);
      if (!this.controller || this.controller.webContents.isDestroyed()) return;
      debuggerApi.off('message', forward);
      if (debuggerApi.isAttached())
        for (const sessionId of sessions.keys())
          void debuggerApi.sendCommand('Target.detachFromTarget', { sessionId }).catch(() => {});
      sessions.clear();
    });
    const command = async (method: string, params: Params, sessionId?: string) => {
      if (!sessionId) {
        switch (method) {
          case 'Target.setDiscoverTargets':
            this.on('Target.targetCreated', created);
            this.on('Target.targetInfoChanged', changed);
            this.on('Target.targetDestroyed', destroyed);
            for (const tab of this.tabs.values()) created({ targetInfo: tab.info() });
            return {};
          case 'Target.getTargets':
            return this.call(method);
          case 'Browser.getVersion':
            return debuggerApi.sendCommand(method);
          case 'Target.attachToTarget': {
            const tab = this.page(params.targetId);
            const result = await debuggerApi.sendCommand(method, {
              targetId: tab.id,
              flatten: true,
            });
            sessions.set(result.sessionId, tab);
            send({
              method: 'Target.attachedToTarget',
              params: { ...result, targetInfo: tab.info(), waitingForDebugger: false },
            });
            return result;
          }
          case 'Target.detachFromTarget':
            if (sessions.delete(params.sessionId)) return debuggerApi.sendCommand(method, params);
        }
        throw new Error('仅允许连接 Athena 网页');
      }
      const tab = sessions.get(sessionId);
      if (!tab || !this.tabs.has(tab.id)) throw new Error('当前网页已关闭');
      if (method === 'Page.bringToFront') return {};
      if (method === 'Target.setAutoAttach') {
        params = { ...params, flatten: true, filter: [{ type: 'iframe' }, { exclude: true }] };
      } else if (!/^(Accessibility|DOM|Input|Runtime|Network|Page|WebMCP)\./.test(method))
        throw new Error('不支持的网页命令');
      const input = method.startsWith('Input.');
      if (input) tab.injecting++;
      try {
        return await debuggerApi.sendCommand(method, params, sessionId);
      } finally {
        if (input) tab.injecting--;
      }
    };
    socket.on('message', async (data) => {
      let id: number | undefined, sessionId: string | undefined;
      try {
        const packet = JSON.parse(data.toString());
        id = packet.id;
        sessionId = packet.sessionId;
        const result = await command(packet.method, packet.params ?? {}, sessionId);
        send({ id, sessionId, result });
      } catch (error) {
        send({ id, sessionId, error: { code: -32000, message: (error as Error).message } });
      }
    });
  }

  close() {
    this.hide();
    this.partition.off('will-download', this.download);
    this.downloadDir = undefined;
    this.activeId = '';
    if (this.sockets) {
      for (const socket of this.sockets.clients) socket.terminate();
      this.sockets.close();
      this.sockets = undefined;
    }
    for (const tab of this.tabs.values()) {
      tab.close();
      if (!tab.contents.isDestroyed()) tab.contents.close({ waitForBeforeUnload: false });
    }
    this.tabs.clear();
    if (this.controller && !this.controller.webContents.isDestroyed())
      this.controller.webContents.close({ waitForBeforeUnload: false });
    this.controller = undefined;
    this.removeAllListeners();
  }
}
