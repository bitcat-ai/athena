import { TurnIcon } from './HoverIcons';
import { ActionButton, Icon } from './ui';
import {
  Button,
  Card,
  Dropdown,
  Label,
  Header,
  Description,
  Input,
  Menu,
  Modal,
  Switch,
  Tabs,
  Tooltip,
} from '@heroui/react';
import {
  Sidebar,
  PromptInput,
  PromptSuggestion,
  ChatMessage as ProChatMessage,
  ChatMessageActions,
  TokenFieldValue,
  usePromptInputTokens,
} from '@heroui-pro/react';
import athenaLogo from './assets/brand/athena-profile.png';
import { Fragment, memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { motion } from 'motion/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AiBookIcon,
  Archive01Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowUpRight01Icon,
  BookOpen01Icon,
  ChartNoAxesCombinedIcon,
  CloudIcon,
  CommandIcon,
  CubeIcon,
  CopyIcon,
  Cursor01Icon,
  EarthIcon,
  Folder01Icon,
  FolderOpenIcon,
  Link02Icon,
  Loading02Icon,
  MessageSquareIcon,
  KeyboardIcon,
  Mic01Icon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PanelRightOpenIcon,
  PlusIcon,
  RefreshCwIcon,
  Search01Icon,
  Settings02Icon,
  ShieldCheckIcon,
  StopIcon,
  TerminalIcon,
  Tick02Icon,
  UnplugIcon,
  XIcon,
} from '@hugeicons-pro/core-stroke-rounded';
import { BrowserPane } from './BrowserPane';
import { LiveVoiceSurface } from './LiveVoiceSurface';
import { LiveTextBar } from './LiveTextBar';
import type { LivePage } from './live-voice-client';
import { VoiceSettings } from './VoiceSettings';
import { SandboxPip } from './SandboxPip';
import type { SandboxPipState } from '../shared/sandbox';
import { ElementInspector } from './ElementInspector';
import { AssistantTurn } from './AssistantTurn';
import { PhaseGlyph } from './PhaseGlyph';
import { ModelPicker } from './ModelPicker';
import { ChoiceSelect } from './ChoiceSelect';
import { codexApprovalMode, codexHostScope } from '../shared/codex-approval';
import { effortName } from './ReasoningSlider';
import { LearningPanel } from './LearningPanel';
import { McpSettings, SkillsSettings } from './LocalIntegrations';
import { SandboxSettings } from './SandboxSettings';
import {
  composerCommands,
  parseComposerCommand,
  slashCommands,
  type ComposerCommand,
} from './composer-commands';
import type { LearningState } from '../shared/learning';
import { MessageQueue } from './MessageQueue';
import { emptyQueue, type MessageQueueState, type QueuedMessage } from '../shared/queue';
import { UsagePanel } from './UsagePanel';
import { AgentIcon } from './AgentIcon';
import { NativeCliMenu } from './NativeCliMenu';
import { WorkbenchNotices, useCodexUpdate } from './WorkbenchNotices';
import { AppToast, type AppToastMessage } from './AppToast';
import { ConversationSearch } from './ConversationSearch';
import { ConversationMenu, DeleteConversationDialog } from './ConversationMenu';
import { UserMenu, WebContextMenu, useAppearance } from './HomeMenus';
import { Onboarding } from './Onboarding';
import './page-transitions.css';
import type { OnboardingState } from '../shared/onboarding';
import {
  copyableText,
  displayPhase,
  endedOutcome,
  phaseGlyph,
  phaseText,
  replyText,
  requestKey,
  type GlyphKind,
} from '../shared/phase';
import {
  agentModelSelection,
  conversationAgent,
  conversationModelSelection,
  supportsBrowser,
  supportsImages,
} from '../shared/agents';
import {
  IMAGE_TYPES,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_TOTAL_BYTES,
  parseImages,
  type ImageAttachment,
} from '../shared/images';
import { ImageAttachments, WorkspaceFileAttachments } from './ImageAttachments';
import { workspaceFilePaths } from '../shared/workspace-files';
import type { ProviderSkill } from '../shared/skills';
import {
  MAX_SKILLS,
  buildSkillSubmission,
  isSkillToken,
  referencedSkills,
  skillReference,
  slashAllSkills,
  type ComposerToken,
} from './composer-skills';
import { isArchived } from '../shared/types';
import type {
  ElementMention,
  AgentInfo,
  AppSnapshot,
  AppEvent,
  BrowserFrame,
  BrowserState,
  ChatMessage,
  Conversation,
  CodexConnectionState,
  ElementDetails,
  ElementEdit,
  ElementRef,
  FeishuState,
  PendingAgentRequest,
  RecordedStep,
  Recording,
  Settings,
  WebExecutorState,
} from '../shared/types';

const emptyBrowser: BrowserState = {
  status: 'starting',
  engine: 'agent-browser',
  tabs: [],
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  recording: false,
  inspecting: false,
};
const observeVoiceMotion = (onChange: () => void) => {
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
};
const voiceMotionReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const emptyFeishu: FeishuState = { status: 'disconnected', paired: false };
type SettingsTab = 'agent' | 'browser' | 'feishu' | 'learning' | 'skills' | 'mcp' | 'sandbox' | 'voice';
const commandIcons = {
  new: PlusIcon,
  model: CommandIcon,
  agent: TerminalIcon,
  skills: AiBookIcon,
  mcp: Link02Icon,
  settings: Settings02Icon,
  usage: ChartNoAxesCombinedIcon,
  browser: EarthIcon,
  stop: StopIcon,
  help: BookOpen01Icon,
};
/** A conversation's state as the sidebar repeats it. */
interface Echo {
  glyph: GlyphKind;
  still?: boolean;
  label: string;
}
const waitingEchoes = { approval: '等你批准', input: '等你回答', handoff: '等你操作' };
function basename(value: string) {
  return value.split(/[\\/]/).filter(Boolean).pop() || '工作目录';
}
function pageSource(value: string) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '';
  }
}
function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,
    '',
  );
}

function sessionLabel(info?: AgentInfo, connection?: CodexConnectionState) {
  if (!info?.available) return info?.path ? '启动异常' : '未检测到';
  if (connection?.status === 'starting') return '初始化中';
  if (connection?.status === 'ready') return '已就绪';
  if (connection?.status === 'error') return '连接失败';
  return '已检测';
}

interface DraftImage extends ImageAttachment {
  size: number;
  error?: string;
}

async function readImageAttachment(file: File, image: DraftImage): Promise<DraftImage> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('图片无法读取，请重新添加图片');
  });
  const pixels = bitmap.width * bitmap.height;
  let normalized: string | undefined;
  try {
    if (pixels > 40_000_000) throw new Error('图片像素过多，请缩小图片后重试');
    if (file.type === 'image/webp') {
      // Electron nativeImage cannot decode WebP; normalize it before host validation.
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('图片无法读取，请重新添加图片');
      context.drawImage(bitmap, 0, 0);
      normalized = canvas.toDataURL('image/png');
    }
  } finally {
    bitmap.close();
  }
  const url =
    normalized ??
    (await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('图片读取失败，请重新添加'));
      reader.onabort = () => reject(new Error('图片读取已取消，请重新添加'));
      reader.readAsDataURL(file);
    }));
  const data = url.slice(url.indexOf(',') + 1);
  const result: DraftImage = {
    ...image,
    data,
    ...(normalized
      ? {
          mimeType: 'image/png',
          name: image.name.replace(/\.webp$/i, '.png'),
          size: atob(data).length,
        }
      : {}),
  };
  parseImages([result]);
  return result;
}

interface DraftEntry {
  text: string;
  field?: TokenFieldValue<ComposerToken>;
  images?: DraftImage[];
  files?: string[];
}
const EMPTY_FIELD = new TokenFieldValue<ComposerToken>([]);
const TOKEN_PATTERN = /^\[ele(\d+)\]$/;
function fieldFromText(text: string) {
  if (!text) return EMPTY_FIELD;
  return new TokenFieldValue<ComposerToken>([{ type: 'text', text }]).withCaretPosition({
    index: 0,
    offset: text.length,
  });
}
/** Next unused [eleN] label; numbers are never reused within a draft so the agent's replies stay unambiguous. */
function nextToken(field: TokenFieldValue<ComposerToken>) {
  const used = field.segments.map((segment) =>
    segment.type === 'token' ? Number(TOKEN_PATTERN.exec(segment.text)?.[1] ?? 0) : 0,
  );
  return `[ele${Math.max(0, ...used) + 1}]`;
}
/** Renders a sent message with its [eleN] tokens shown as element chips. */
function MentionText({ text, mentions }: { text: string; mentions?: ElementMention[] }) {
  if (!mentions?.length) return <>{text}</>;
  return (
    <>
      {text.split(/(\[ele\d+\])/g).map((part, index) => {
        const mention = mentions.find((item) => item.token === part);
        return mention ? (
          <span
            key={index}
            className="element-chip"
            title={`${mention.tag}${mention.role ? ` · ${mention.role}` : ''} · ${mention.name}`}
          >
            <Icon icon={Cursor01Icon} size={11} aria-hidden />
            <span className="element-reference-label">{mention.name}</span>
            <small>{part.slice(1, -1)}</small>
          </span>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        );
      })}
    </>
  );
}

const ReplyMarkdown = memo(function ReplyMarkdown({
  text,
  onOpenLink,
}: {
  text: string;
  onOpenLink: (url: string) => void;
}) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      components={{
        img: () => null,
        a: ({ href, children }) => (
          <a
            href={href}
            onClick={(event) => {
              event.preventDefault();
              if (href) onOpenLink(href);
            }}
          >
            {children}
          </a>
        ),
      }}
    >
      {text}
    </Markdown>
  );
});

export default function App() {
  const [appearance, setAppearance] = useAppearance();
  const [loaded, setLoaded] = useState(false);
  const [startupError, setStartupError] = useState('');
  const [onboardingState, setOnboardingState] = useState<OnboardingState>();
  const [onboardingVisible, setOnboardingVisible] = useState(false);
  const [initialOnboarding, setInitialOnboarding] = useState(true);
  const [openingOnboarding, setOpeningOnboarding] = useState(false);
  const [workbenchMounted, setWorkbenchMounted] = useState(false);
  const [onboardingTransition, setOnboardingTransition] = useState(false);
  const onboardingStateRef = useRef<OnboardingState | undefined>(undefined);
  const [localUserName, setLocalUserName] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [showUsage, setShowUsage] = useState(false);
  const [settings, setSettings] = useState<Settings>({ workspace: '', agent: 'codex' });
  const [skills, setSkills] = useState<AppSnapshot['skills']>([]);
  const [providerSkills, setProviderSkills] = useState<ProviderSkill[]>([]);
  const [providerSkillDiscovery, setProviderSkillDiscovery] =
    useState<AppSnapshot['providerSkillDiscovery']>();
  const [pendingExternalConnections, setPendingExternalConnections] = useState<
    NonNullable<AppSnapshot['pendingExternalConnections']>
  >([]);
  const workspaceLabel =
    settings.workspaceMode === 'personal' ? '不绑定文件夹' : basename(settings.workspace);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [codexConnection, setCodexConnection] = useState<CodexConnectionState>({ status: 'idle' });
  const [browser, setBrowser] = useState<BrowserState>(emptyBrowser);
  const [web, setWeb] = useState<WebExecutorState>({ status: 'stopped' });
  const [sandboxPips, setSandboxPips] = useState<SandboxPipState[]>([]);
  // The sandbox window in use sits in front of the others, and stays there until another is used.
  const [frontPip, setFrontPip] = useState<string>();
  useEffect(() => {
    const running = sandboxPips.filter((pip) => pip.running).map((pip) => `${pip.conversationId}:${pip.target}`);
    if (running.length) setFrontPip((front) => (front && running.includes(front) ? front : running.at(-1)));
  }, [sandboxPips]);
  const [sandboxEnabled, setSandboxEnabled] = useState(false);
  const [nativeRecordId, setNativeRecordId] = useState<string>();
  const [feishu, setFeishu] = useState<FeishuState>(emptyFeishu);
  const [learning, setLearning] = useState<LearningState>({
    enabled: true,
    items: [],
    repositories: [],
  });
  const [queue, setQueue] = useState<MessageQueueState>(emptyQueue);
  // The host keeps the words of a queued message; its tokens and images stay here for editing.
  const queuedDrafts = useRef(new Map<string, DraftEntry>());
  const sending = useRef(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setConversationId] = useState<string>();
  const [showArchived, setShowArchived] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Conversation>();
  const [deleting, setDeleting] = useState(false);
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [liveSteps, setLiveSteps] = useState<RecordedStep[]>([]);
  const [drafts, setDrafts] = useState<Record<string, DraftEntry>>({});
  const unsentDevDraft =
    import.meta.env.DEV &&
    Object.values(drafts).some(
      (draft) => draft.text.length || draft.images?.length || draft.files?.length,
    );
  useEffect(() => {
    if (import.meta.env.DEV)
      void window.workbench.invoke('dev:unsent-drafts', unsentDevDraft).catch(() => {});
  }, [unsentDevDraft]);
  const [sidebar, setSidebar] = useState(true);
  const [browserVisible, setBrowserVisible] = useState(false);
  const [liveTextId, setLiveTextId] = useState<string>();
  const [liveDrafts, setLiveDrafts] = useState<Record<string, string>>({});
  const [voiceConversationId, setVoiceConversationId] = useState<string>();
  const [voiceInCall, setVoiceInCall] = useState(false);
  const [voiceReview, setVoiceReview] = useState(false);
  const reduceVoiceMotion = useSyncExternalStore(observeVoiceMotion, voiceMotionReduced, () => true);
  const [browserVoiceAnchor, setBrowserVoiceAnchor] = useState<HTMLDivElement | null>(null);
  const [composerVoiceAnchor, setComposerVoiceAnchor] = useState<HTMLDivElement | null>(null);
  const homeVoiceTop = useRef<number | undefined>(undefined);
  const openingVoice = useRef(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const editingElement = inspectorOpen && browserVisible;
  const [browserWidth, setBrowserWidth] = useState<number>();
  const [panelWidth, setPanelWidth] = useState(1100);
  const [resizingBrowser, setResizingBrowser] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [agentMenu, setAgentMenu] = useState(false);
  const [modelMenuRequest, setModelMenuRequest] = useState(0);
  const [commandHelp, setCommandHelp] = useState(false);
  const [pendingRequests, setPendingRequests] = useState<PendingAgentRequest[]>([]);
  const [toast, setToast] = useState<AppToastMessage>();
  const [refreshing, setRefreshing] = useState(false);
  const [savingDefaultAgent, setSavingDefaultAgent] = useState(false);
  const [savingPermissions, setSavingPermissions] = useState(false);
  const [switchingAgent, setSwitchingAgent] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [retryingBrowser, setRetryingBrowser] = useState(false);
  const [manualAppId, setManualAppId] = useState('');
  const [manualSecret, setManualSecret] = useState('');
  const [knowledgeRoot, setKnowledgeRoot] = useState('');
  useEffect(() => setKnowledgeRoot(settings.knowledgeRoot ?? ''), [settings.knowledgeRoot]);
  const composer = useRef<HTMLDivElement>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const pickerDraftKey = useRef<string>(undefined);
  const panels = useRef<HTMLDivElement>(null);
  const resizeStart = useRef<{ x: number; width: number } | undefined>(undefined);
  const revealBrowserOnTool = useRef(true);
  const scroll = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const lastFrame = useRef<BrowserFrame | undefined>(undefined);
  const [voicePage, setVoicePage] = useState<LivePage>();
  const activeBrowserTab = useRef<string | undefined>(undefined);
  const workspaceConversations = conversations.filter(
    (item) => !item.workspace || item.workspace === settings.workspace,
  );
  const openConversations = workspaceConversations.filter((item) => !isArchived(item));
  const archivedConversations = workspaceConversations.filter(isArchived);
  // 没有已归档的对话时回到对话列表，之后再归档也不会被带进归档列表。
  if (showArchived && !archivedConversations.length) setShowArchived(false);
  const conversation = workspaceConversations.find((item) => item.id === selectedId);
  const conversationId = conversation?.id;
  const archived = Boolean(conversation && isArchived(conversation));
  const conversationRequests = pendingRequests.filter(
    (item) => item.conversationId === conversationId,
  );
  const draftKey = JSON.stringify([settings.workspace, conversationId]);
  const draftEntry = drafts[draftKey];
  const draft = draftEntry?.text ?? '';
  const images = draftEntry?.images ?? [];
  const files = draftEntry?.files ?? [];
  // Before the first send there is no host ID. Keep that draft reachable after navigation.
  const sidebarConversations = showArchived
    ? archivedConversations
    : drafts[JSON.stringify([settings.workspace, null])]?.text ||
        drafts[JSON.stringify([settings.workspace, null])]?.images?.length ||
        drafts[JSON.stringify([settings.workspace, null])]?.files?.length
      ? [{ id: undefined, title: '未发送草稿', messages: [] }, ...openConversations]
      : openConversations;
  const field = draftEntry?.field ?? EMPTY_FIELD;
  const storeField = (next: TokenFieldValue<ComposerToken>) =>
    setDrafts((previous) => ({
      ...previous,
      [draftKey]: { ...previous[draftKey], text: next.toString(), field: next },
    }));
  // Page elements live in the draft as inline [eleN] tokens and need no trigger character.
  // A slash at the start of a word opens the Skills of the current CLI.
  const tokens = usePromptInputTokens<ComposerToken>({
    triggers: ['/', '$', '@'],
    value: field,
    onChange: storeField,
  });
  const skillMenuOpen = tokens.isOpen && (tokens.trigger === '/' || tokens.trigger === '$');
  const fileMenuOpen = tokens.isOpen && tokens.trigger === '@';
  const [fileResults, setFileResults] = useState<{
    key: string;
    paths: string[];
    error?: string;
  }>();
  const fileQueryKey = JSON.stringify([draftKey, tokens.query]);
  const fileOptions = fileResults?.key === fileQueryKey ? fileResults.paths : [];
  useEffect(() => {
    if (!fileMenuOpen) return;
    let current = true;
    const timer = setTimeout(() => {
      window.workbench
        .invoke<string[]>('workspace:find-files', {
          workspace: settings.workspace,
          query: tokens.query,
        })
        .then((paths) => {
          if (current) setFileResults({ key: fileQueryKey, paths });
        })
        .catch((error) => {
          if (current) setFileResults({ key: fileQueryKey, paths: [], error: errorText(error) });
        });
    }, 100);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [fileMenuOpen, fileQueryKey, settings.workspace, tokens.query]);
  const skillOptions = skillMenuOpen
    ? slashAllSkills(skills ?? [], providerSkills, providerSkillDiscovery, tokens.query).slice(
        0,
        32,
      )
    : [];
  const commandOptions = slashCommands(
    tokens.query,
    !images.length &&
      !files.length &&
      tokens.trigger === '/' &&
      field.segments.every((item) => item.type === 'text') &&
      /^\/[^\s]*$/.test(draft),
  );
  const chosenSkills = new Set(referencedSkills(field.segments));
  const skillMenuVisible = skillMenuOpen && (skillOptions.length > 0 || commandOptions.length > 0);
  const skillUnavailable = (name: string) =>
    chosenSkills.has(name) || chosenSkills.size >= MAX_SKILLS;
  const skillTrigger = tokens.trigger === '/' ? '/' : '$';
  const insertSkill = (skill: (typeof skillOptions)[number]) => {
    const reference = skillReference(skill, skillTrigger);
    tokens.insertToken(reference.text, { value: reference.value });
  };
  const focusComposer = () => tokens.inputRef.current?.focus();
  const setDraft = (text: string) => storeField(fieldFromText(text));
  const clearDraft = () =>
    setDrafts((previous) => {
      const next = { ...previous };
      delete next[draftKey];
      return next;
    });
  const removeImage = (id: string) => {
    setDrafts((previous) => ({
      ...previous,
      [draftKey]: {
        ...previous[draftKey],
        text: previous[draftKey]?.text ?? '',
        images: previous[draftKey]?.images?.filter((image) => image.id !== id),
      },
    }));
    focusComposer();
  };
  const pasteImages = (event: React.ClipboardEvent) => {
    const files = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith('image/'),
    );
    if (!files.length || archived) return;
    if (!event.clipboardData.getData('text/plain')) {
      event.preventDefault();
      event.stopPropagation();
    }
    addImages(files);
  };
  const addImages = (files: File[]) => {
    if (!files.length || archived) return;
    if (files.some((file) => !IMAGE_TYPES.includes(file.type as DraftImage['mimeType']))) {
      showToast('支持 PNG、JPEG 或 WebP 图片', true);
      return;
    }
    if (files.some((file) => file.size > MAX_IMAGE_BYTES)) {
      showToast('单张图片不能超过 5 MB', true);
      return;
    }
    const added: DraftImage[] = files.map((file) => ({
      id: crypto.randomUUID(),
      name: (file.name || '粘贴的图片').slice(0, 128),
      mimeType: file.type as DraftImage['mimeType'],
      size: file.size,
      data: '',
    }));
    const current = drafts[draftKey]?.images ?? [];
    if (
      current.length + added.length > MAX_IMAGES ||
      [...current, ...added].reduce((sum, image) => sum + image.size, 0) > MAX_IMAGE_TOTAL_BYTES
    ) {
      showToast('每条消息最多 4 张图片，总大小不能超过 10 MB', true);
      return;
    }
    // Reserve each slot before reading; removal or clearing the draft cancels its late result.
    flushSync(() =>
      setDrafts((previous) => ({
        ...previous,
        [draftKey]: {
          ...previous[draftKey],
          text: previous[draftKey]?.text ?? '',
          images: [...(previous[draftKey]?.images ?? []), ...added],
        },
      })),
    );
    added.forEach((image, index) => {
      void readImageAttachment(files[index], image)
        .catch((error) => ({ ...image, error: errorText(error) }))
        .then((result) => {
          setDrafts((previous) => {
            const entry = previous[draftKey];
            if (!entry?.images?.some((item) => item.id === image.id)) return previous;
            const nextImages = entry.images.map((item) => (item.id === image.id ? result : item));
            const resolved =
              nextImages.reduce((sum, item) => sum + item.size, 0) > MAX_IMAGE_TOTAL_BYTES
                ? {
                    ...result,
                    data: '',
                    error: '图片读取后总大小超过 10 MB，请移除部分图片或缩小后重试',
                  }
                : result;
            return {
              ...previous,
              [draftKey]: {
                ...entry,
                images: entry.images.map((item) => (item.id === image.id ? resolved : item)),
              },
            };
          });
        });
    });
  };
  /** Elements referenced by tokens in the current draft, in order of appearance. */
  const mentions = field.segments.flatMap((segment) =>
    segment.type === 'token' && segment.value && !isSkillToken(segment.value)
      ? [segment.value]
      : [],
  );
  /**
   * Embeds a page element in the draft as an inline token at the caret. Picking the same element
   * again reuses its token, and an inspector edit attaches to that token instead of adding one.
   */
  const insertMention = (element: ElementRef, edit?: ElementEdit, surround?: [string, string]) => {
    const existing = mentions.find((item) => item.ref === element.ref);
    const index = field.segments.findIndex(
      (segment) => segment.type === 'token' && segment.value === existing,
    );
    const current = existing ? field.segments[index] : undefined;
    const previousEdit = existing?.edit;
    const token = current?.text ?? nextToken(field);
    const carried = edit ?? previousEdit;
    const mention: ElementMention = {
      token,
      ref: element.ref,
      tag: element.tag,
      name: element.name || element.tag,
      role: element.role,
      ...(carried ? { edit: carried } : {}),
    };
    let next: TokenFieldValue<ComposerToken>;
    if (current) {
      next = field.replaceRangeWithSegments(
        { index, offset: 0 },
        { index, offset: current.text.length },
        [{ type: 'token', text: token, value: mention }],
        false,
      );
    } else if (surround && !field.toString().trim()) {
      next = new TokenFieldValue<ComposerToken>([
        { type: 'text', text: surround[0] },
        { type: 'token', text: token, value: mention },
        { type: 'text', text: surround[1] },
      ]).withCaretPosition({ index: 2, offset: surround[1].length });
    } else {
      const at = field.caretPosition;
      next = field.replaceRangeWithSegments(
        at,
        at,
        [
          { type: 'token', text: token, value: mention },
          { type: 'text', text: ' ' },
        ],
        false,
      );
      const inserted = next.segments.findIndex(
        (segment) => segment.type === 'token' && segment.value === mention,
      );
      if (inserted >= 0) next = next.withCaretPosition({ index: inserted + 1, offset: 1 });
    }
    storeField(next);
    focusComposer();
  };
  const insertMentionRef = useRef(insertMention);
  insertMentionRef.current = insertMention;
  const currentView = {
    id: conversationId,
    agent: conversation ? conversationAgent(conversation) : settings.agent,
    workspace: settings.workspace,
    draftKey,
    hasDraft: !!draft || !!images.length || !!files.length,
    files,
  };
  const viewedConversation = useRef(currentView);
  viewedConversation.current = currentView;
  const addFiles = (selected: string[], fromMention = false) => {
    if (!selected.length || viewedConversation.current.draftKey !== draftKey) return;
    const unique = [...new Set([...viewedConversation.current.files, ...selected])];
    try {
      workspaceFilePaths(unique);
    } catch (error) {
      showToast(errorText(error), true);
      return;
    }
    const nextField =
      fromMention && tokens.anchor
        ? field.replaceRangeWithSegments(tokens.anchor, field.caretPosition, [], true)
        : undefined;
    setDrafts((previous) => ({
      ...previous,
      [draftKey]: {
        ...previous[draftKey],
        text: previous[draftKey]?.text ?? '',
        files: unique,
        ...(nextField ? { field: nextField, text: nextField.toString() } : {}),
      },
    }));
    if (fromMention) tokens.close();
    requestAnimationFrame(focusComposer);
  };
  const removeFile = (file: string) => {
    setDrafts((previous) => ({
      ...previous,
      [draftKey]: {
        ...previous[draftKey],
        files: previous[draftKey]?.files?.filter((item) => item !== file),
      },
    }));
    focusComposer();
  };
  const messages = conversation?.messages || [];
  const voiceElsewhere = Boolean(settingsTab || showUsage);
  const voiceVisible = Boolean(voiceConversationId && voiceConversationId === conversationId &&
    !archived && !onboardingVisible && (!voiceElsewhere || voiceInCall));
  const voiceMode = !voiceVisible ? undefined : voiceElsewhere || voiceReview || conversationRequests.length ? 'compact'
    : browserVisible ? 'browser' : 'chat';
  const loginRequest = conversationRequests.length === 1 && conversationRequests[0].kind === 'approval' &&
    conversationRequests[0].request.action === 'browser-help' && conversationRequests[0].request.loginCheck
      ? conversationRequests[0] : undefined;
  const liveTyping = Boolean(liveTextId && liveTextId === conversationId && browserVisible &&
    !voiceVisible && !archived && !voiceElsewhere && !onboardingVisible && (!conversationRequests.length || loginRequest));
  const fullBrowser = liveTyping || voiceMode === 'browser';
  const sidebarShown = sidebar && !fullBrowser;
  const liveDraft = liveDrafts[draftKey] ?? '';
  useEffect(() => {
    if (!liveTyping) {
      setLiveTextId(undefined);
      return;
    }
    return () => {
      void window.workbench.invoke('live-text:leave', { id: conversationId }).catch(() => {});
    };
  }, [liveTyping, conversationId, browser.activeTabId]);
  useEffect(() => {
    if (voiceConversationId && (voiceConversationId !== conversationId || archived ||
      onboardingVisible || (!voiceInCall && (showUsage || (settingsTab && settingsTab !== 'voice'))))) {
      setVoiceConversationId(undefined);
      setVoiceInCall(false);
    }
  }, [voiceConversationId, conversationId, archived, voiceInCall, showUsage, onboardingVisible, settingsTab]);
  useEffect(() => {
    if (voiceVisible && conversationRequests.length) {
      setInspectorOpen(false);
      stickToBottom.current = true;
    }
  }, [voiceVisible, conversationRequests.length]);
  const isHome = !messages.length && !browserVisible && !editingElement && (!voiceVisible || voiceMode === 'chat');
  // Offers come from the page that is showing, and step aside as soon as there is a draft.
  const pageOffers =
    browserVisible && browser.status === 'ready' && !voiceVisible && !archived && !editingElement &&
    !draft.trim() && !messages.some((message) => message.status === 'streaming')
      ? (browser.tabs.find((tab) => tab.id === browser.activeTabId && !tab.loading)?.hints ?? [])
      : [];
  const setupRequired = Boolean(
    onboardingState?.requiresSetup && onboardingState.workspace.status !== 'ready',
  );
  const busy = conversations.some((item) =>
    item.messages.some((message) => message.status === 'streaming'),
  );
  const currentBusy = messages.some((message) => message.status === 'streaming');
  const queued = queue.items.filter((item) => item.conversationId === conversationId);
  /** Phase of the turn a conversation is on, read by every surface outside the message list. */
  const turnPhase = (item: { id?: string; messages: ChatMessage[] }) => {
    const requests = pendingRequests.filter((pending) => pending.conversationId === item.id);
    // An open request points at its own turn; otherwise the latest turn speaks for the conversation.
    const message =
      item.messages.find((message) => message.id === requests[0]?.messageId) ??
      item.messages.at(-1);
    if (message?.role !== 'assistant') return undefined;
    return displayPhase(
      message,
      requests.filter((pending) => pending.messageId === message.id),
    );
  };
  const currentPhase = conversation && turnPhase(conversation);
  const runningConversation = conversations.find((item) => {
    const phase = turnPhase(item);
    return phase && phase.kind !== 'ended';
  });
  const runningPhase = runningConversation && {
    phase: turnPhase(runningConversation)!,
    agent: conversationAgent(runningConversation),
  };
  /** What the sidebar says about a conversation: nothing unless it is running or needs a look. */
  const conversationEcho = (item: {
    id?: string;
    messages: ChatMessage[];
    agent?: Conversation['agent'];
  }): Echo | undefined => {
    const phase = turnPhase(item);
    if (!phase) return undefined;
    if (phase.kind === 'waiting')
      return { glyph: 'wait', still: true, label: waitingEchoes[phase.request] };
    if (phase.kind !== 'ended')
      return { glyph: phaseGlyph(phase, conversationAgent(item)), label: '运行中' };
    return phase.outcome === 'blocked'
      ? { glyph: 'warn', still: true, label: '待核对' }
      : undefined;
  };
  const currentAgentId = conversation ? conversationAgent(conversation) : settings.agent;
  const currentAgent = agents.find((item) => item.id === currentAgentId);
  const sendable =
    loaded &&
    !setupRequired &&
    Boolean(draft.trim() || images.length || files.length) &&
    images.every((image) => image.data) &&
    (!images.length || supportsImages(currentAgentId)) &&
    Boolean(currentAgent?.available && currentAgent.supported);
  /** A turn is running somewhere: what is in the field would join the queue. */
  const queueable = busy && sendable;
  const defaultAgent = agents.find((item) => item.id === settings.agent);
  const currentSelection = conversation
    ? conversationModelSelection(settings, conversation)
    : agentModelSelection(settings, currentAgentId);
  const conversationSettings: Settings = {
    ...settings,
    agent: currentAgentId,
    modelSelections: { ...settings.modelSelections, [currentAgentId]: currentSelection },
  };
  const codexInfo = agents.find((item) => item.id === 'codex');
  const { update: codexUpdate, refresh: refreshCodexUpdate } = useCodexUpdate(
    codexInfo,
    workbenchMounted && !onboardingVisible,
  );
  const currentConnection =
    codexConnection.conversationId === conversationId ? codexConnection : undefined;
  const agentStatus = sessionLabel(currentAgent, currentConnection);
  const approvalMode = codexApprovalMode(settings);
  const permissions = currentConnection?.permissions;
  const hostScope = codexHostScope(permissions);
  const latestAssistant = messages.findLast((message) => message.role === 'assistant');
  const executionModel =
    latestAssistant?.model?.source !== 'unconfirmed' ? latestAssistant?.model : undefined;
  const connected = feishu.status === 'connected' && feishu.paired;
  const minDrawerWidth = 390;
  const maxDrawerWidth = Math.max(minDrawerWidth, panelWidth - 420);
  const clampDrawerWidth = (width: number) =>
    Math.round(Math.min(maxDrawerWidth, Math.max(minDrawerWidth, width)));
  const drawerWidth = clampDrawerWidth(browserWidth ?? Math.min(620, panelWidth / 2));

  const showToast = useCallback((text: string, error = false, copiedMessageId?: string) => {
    setToast((current) =>
      current?.text === text &&
      current.error === error &&
      current.copiedMessageId === copiedMessageId
        ? current
        : { text, error, copiedMessageId },
    );
  }, []);
  const dismissToast = useCallback((message: AppToastMessage) => {
    setToast((current) => (current === message ? undefined : current));
  }, []);
  const acceptOnboardingState = useCallback((next: OnboardingState) => {
    const previous = onboardingStateRef.current;
    if (previous && (previous.sessionId !== next.sessionId || next.revision < previous.revision))
      return false;
    onboardingStateRef.current = next;
    setOnboardingState(next);
    if (next.selectedAgent)
      setSettings((previous) => ({ ...previous, agent: next.selectedAgent! }));
    return true;
  }, []);
  const action = useCallback(
    async <T = unknown,>(name: string, payload?: unknown): Promise<T> => {
      try {
        return await window.workbench.invoke<T>(name, payload);
      } catch (error) {
        showToast(errorText(error), true);
        return undefined as T;
      }
    },
    [showToast],
  );
  /** 只复制消息正文；页面上下文、工具事件和执行记录不进入剪贴板。 */
  const copyMessage = useCallback(
    async (message: ChatMessage) => {
      const label = message.role === 'user' ? '消息' : '回答';
      try {
        const copied = await window.workbench.invoke<boolean>('app:copy', { text: message.text });
        if (copied !== true) throw new Error('没有收到复制结果，请重试');
        showToast(`已复制${label}`, false, message.id);
      } catch (error) {
        showToast(`复制${label}失败：${errorText(error)}`, true);
      }
    },
    [showToast],
  );
  const upsert = useCallback((next: Conversation) => {
    setConversations((previous) =>
      [next, ...previous.filter((item) => item.id !== next.id)].sort(
        (a, b) => b.updatedAt - a.updatedAt,
      ),
    );
    const view = viewedConversation.current;
    // A host-created conversation must not take over an unsent first draft.
    if (
      !isArchived(next) &&
      !view.hasDraft &&
      (!next.workspace || next.workspace === view.workspace)
    )
      setConversationId((previous) => previous ?? next.id);
  }, []);
  useEffect(() => {
    if (!window.workbench) {
      showToast('请在 Athena 桌面应用中打开这个工作区', true);
      return;
    }
    let disposed = false;
    let browserUpdated = false;
    let webUpdated = false;
    let browserError: string | undefined;
    let webError: string | undefined;
    let feishuUpdated = false;
    let learningUpdated = false;
    let queueUpdated = false;
    type RequestChange = (previous: PendingAgentRequest[]) => PendingAgentRequest[];
    let beforeSnapshot: RequestChange[] | undefined = [];
    const changeRequests = (change: RequestChange) => {
      beforeSnapshot?.push(change);
      setPendingRequests(change);
    };
    let codexUpdated = false;
    let sandboxUpdated = false;
    const handle = (event: AppEvent) => {
      if (event.type === 'sandbox:pip') {
        sandboxUpdated = true;
        setSandboxPips(event.states ?? (event.state ? [event.state] : []));
      } else if (event.type === 'onboarding:state') {
        acceptOnboardingState(event.state);
      } else if (event.type === 'mcp:connections') {
        setPendingExternalConnections(event.connections ?? []);
      } else if (event.type === 'codex:state') {
        if (
          event.state.conversationId &&
          viewedConversation.current.id &&
          event.state.conversationId !== viewedConversation.current.id
        )
          return;
        codexUpdated = true;
        setCodexConnection(event.state);
      } else if (event.type === 'web:state') {
        webUpdated = true;
        const previousError = webError;
        webError = event.state.error;
        if (event.state.status === 'ready' && previousError)
          setToast((current) =>
            current?.error && current.text === previousError ? undefined : current,
          );
        setWeb(event.state);
      } else if (event.type === 'browser:frame') {
        if (!event.frame.tabId || event.frame.tabId === activeBrowserTab.current)
          lastFrame.current = event.frame;
      } else if (event.type === 'browser:state') {
        browserUpdated = true;
        const previousError = browserError;
        browserError = event.state.error;
        if (event.state.binaryPath && !event.state.error && previousError)
          setToast((current) =>
            current?.error && current.text === previousError ? undefined : current,
          );
        activeBrowserTab.current = event.state.activeTabId;
        setBrowser((previous) => {
          if (event.state.recording && !previous.recording) setLiveSteps([]);
          return event.state;
        });
      } else if (event.type === 'browser:step')
        setLiveSteps((previous) => {
          const index = previous.findIndex((step) => step.id === event.step.id);
          return index < 0
            ? [...previous, event.step]
            : previous.map((step) => (step.id === event.step.id ? event.step : step));
        });
      else if (event.type === 'browser:selected') {
        // Picking embeds the element in the draft; edits and undos only re-report it.
        if (event.reason !== 'edit') insertMentionRef.current(event.element);
      } else if (event.type === 'recording:saved')
        setRecordings((previous) => [
          event.recording,
          ...previous.filter((item) => item.id !== event.recording.id),
        ]);
      else if (event.type === 'feishu:state') {
        feishuUpdated = true;
        setFeishu(event.state);
        if (event.state.status !== 'configuring') setConnecting(false);
      } else if (event.type === 'learning:state') {
        learningUpdated = true;
        setLearning(event.state);
      } else if (event.type === 'queue:state') {
        queueUpdated = true;
        setQueue(event.state);
        const waiting = new Set(event.state.items.map((item) => item.id));
        for (const id of queuedDrafts.current.keys())
          if (!waiting.has(id)) queuedDrafts.current.delete(id);
      } else if (event.type === 'conversation:updated') upsert(event.conversation);
      else if (event.type === 'notice') showToast(event.message, event.level === 'error');
      else if (event.type === 'agent:event') {
        const agentEvent = event.event;
        if (agentEvent.type === 'status' && agentEvent.status === 'starting')
          revealBrowserOnTool.current = true;
        if (
          agentEvent.type === 'tool' &&
          (agentEvent.call.name.startsWith('workbench_browser_') ||
            agentEvent.call.name.startsWith('web_')) &&
          revealBrowserOnTool.current
        ) {
          setBrowserVisible(true);
          revealBrowserOnTool.current = false;
        }
        // A guide happens on the page: it is brought into view even late in a turn.
        if (
          agentEvent.type === 'tool' &&
          agentEvent.call.name === 'workbench_browser_guide' &&
          agentEvent.call.status === 'running'
        )
          setBrowserVisible(true);
        if (agentEvent.type === 'approval' || agentEvent.type === 'user-input') {
          if (agentEvent.type === 'approval' && agentEvent.request.loginCheck &&
              event.conversationId === viewedConversation.current.id) setBrowserVisible(true);
          const pending: PendingAgentRequest =
            agentEvent.type === 'approval'
              ? {
                  conversationId: event.conversationId,
                  messageId: event.messageId,
                  kind: 'approval',
                  request: agentEvent.request,
                }
              : {
                  conversationId: event.conversationId,
                  messageId: event.messageId,
                  kind: 'input',
                  request: agentEvent.request,
                };
          changeRequests((previous) => {
            const key = requestKey(pending);
            const index = previous.findIndex((item) => requestKey(item) === key);
            return index < 0
              ? [...previous, pending]
              : previous.map((item, i) => (i === index ? pending : item));
          });
        }
        if (
          agentEvent.type === 'request-resolved' ||
          agentEvent.type === 'complete' ||
          agentEvent.type === 'error'
        ) {
          changeRequests((previous) =>
            previous.filter(
              (item) =>
                item.conversationId !== event.conversationId ||
                item.messageId !== event.messageId ||
                (agentEvent.type === 'request-resolved' && item.request.id !== agentEvent.id),
            ),
          );
        }
        setConversations((previous) =>
          previous.map((item) => {
            if (item.id !== event.conversationId) return item;
            const updated = [...item.messages];
            const index = updated.findIndex((message) => message.id === event.messageId);
            if (index < 0) return item;
            const message = {
              ...updated[index],
              tools: [...(updated[index].tools || [])],
              execution: [...(updated[index].execution || [])],
            };
            if (agentEvent.type === 'delta') message.text += agentEvent.text;
            if (agentEvent.type === 'run-started' || agentEvent.type === 'model')
              message.model = agentEvent.model;
            if (agentEvent.type === 'plan') message.plan = agentEvent.steps;
            if (agentEvent.type === 'web-execution') {
              message.execution ??= [];
              message.execution.push(agentEvent.event);
              if (agentEvent.event.kind === 'plan') message.plan = agentEvent.event.plan;
            }
            if (agentEvent.type === 'tool') {
              const ti = message.tools.findIndex((tool) => tool.id === agentEvent.call.id);
              if (ti < 0) message.tools.push(agentEvent.call);
              else message.tools[ti] = agentEvent.call;
            }
            if (agentEvent.type === 'status' && agentEvent.phase) message.phase = agentEvent.phase;
            if (agentEvent.type === 'request-resolved' && agentEvent.resolved)
              message.requests = [...(message.requests ?? []), agentEvent.resolved];
            if (agentEvent.type === 'complete') {
              message.status = 'done';
              if (!message.text && agentEvent.text) message.text = agentEvent.text;
            }
            if (agentEvent.type === 'error') {
              message.status = 'error';
              message.failure = agentEvent.message;
              if (!message.text) message.text = agentEvent.message;
            }
            if (agentEvent.type === 'complete' || agentEvent.type === 'error') {
              // The host settles the outcome; without one the turn is judged from its own record.
              message.phase = agentEvent.phase ?? {
                kind: 'ended',
                outcome: endedOutcome(message, message.phase?.kind === 'stopping'),
              };
              message.endedAt = Date.now();
            }
            updated[index] = message;
            return { ...item, messages: updated };
          }),
        );
      }
    };
    const unsubscribe = window.workbench.onEvent(handle);
    void window.workbench
      .invoke<AppSnapshot>('app:snapshot')
      .then((snapshot) => {
        if (disposed) return;
        lastFrame.current ??= snapshot.browserFrame;
        setSettings(snapshot.settings);
        setLocalUserName(snapshot.localUser?.name || '');
        if (!webUpdated) {
          webError = snapshot.web?.error;
          setWeb(snapshot.web ?? { status: 'stopped' });
        }
        setAgents(snapshot.agents);
        setSkills(snapshot.skills ?? []);
        setProviderSkills(snapshot.providerSkills ?? []);
        setProviderSkillDiscovery(snapshot.providerSkillDiscovery);
        setPendingExternalConnections(snapshot.pendingExternalConnections ?? []);
        if (!codexUpdated) setCodexConnection(snapshot.codexConnection ?? { status: 'idle' });
        if (!browserUpdated) {
          browserError = snapshot.browser.error;
          activeBrowserTab.current = snapshot.browser.activeTabId;
          setBrowser(snapshot.browser);
        }
        if (!feishuUpdated) setFeishu(snapshot.feishu);
        if (!learningUpdated && snapshot.learning) setLearning(snapshot.learning);
        if (!queueUpdated && snapshot.queue) setQueue(snapshot.queue);
        // Events can arrive while the initial snapshot is in flight.
        setPendingRequests(
          (beforeSnapshot ?? []).reduce(
            (items, change) => change(items),
            snapshot.pendingRequests ?? [],
          ),
        );
        beforeSnapshot = undefined;
        setConversations(snapshot.conversations);
        setRecordings(snapshot.recordings);
        const scoped = snapshot.conversations.filter(
          (item) =>
            !isArchived(item) &&
            (!item.workspace || item.workspace === snapshot.settings.workspace),
        );
        setConversationId(
          scoped.find((item) => item.id === snapshot.codexConnection?.conversationId)?.id ??
            scoped[0]?.id,
        );
        if (snapshot.onboarding) acceptOnboardingState(snapshot.onboarding);
        if (!sandboxUpdated)
          setSandboxPips(
            snapshot.sandboxPips ?? (snapshot.sandboxPip ? [snapshot.sandboxPip] : []),
          );
        setSandboxEnabled(Array.isArray(snapshot.sandboxViews));
        const setup = onboardingStateRef.current;
        const firstUse = Boolean(
          setup?.requiresSetup && (setup.status === 'new' || setup.status === 'in-progress'),
        );
        setOnboardingVisible(firstUse);
        setWorkbenchMounted(!firstUse);
        setInitialOnboarding(true);
        setLoaded(true);
      })
      .catch((error) => setStartupError(errorText(error)));
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [showToast, upsert, acceptOnboardingState]);
  useEffect(() => {
    if (
      !loaded ||
      !workbenchMounted ||
      onboardingVisible ||
      !conversationId ||
      archived ||
      !currentAgent?.supported
    )
      return;
    let disposed = false;
    void window.workbench
      .invoke<CodexConnectionState>('conversation:prepare', { conversationId })
      .then((state) => {
        if (!disposed) setCodexConnection(state);
      })
      .catch((error) => {
        if (!disposed)
          setCodexConnection({ status: 'error', conversationId, message: errorText(error) });
      });
    return () => {
      disposed = true;
    };
  }, [
    loaded,
    workbenchMounted,
    onboardingVisible,
    conversationId,
    archived,
    currentAgentId,
    currentAgent?.supported,
    settings.workspace,
    currentSelection?.model,
    currentSelection?.effort,
  ]);
  useEffect(() => {
    // 打开一段未归档的对话时，侧栏回到对话列表。
    if (conversationId && !archived) setShowArchived(false);
  }, [conversationId, archived]);
  const discoveredSkillsFor = useRef('');
  useEffect(() => {
    if (!loaded || !workbenchMounted || onboardingVisible) return;
    // Match the existing effect cancellation pattern: old conversation responses
    // must never populate the new conversation's menu.
    const key = JSON.stringify([conversationId, currentAgentId, settings.workspace]);
    if (!skillMenuOpen && discoveredSkillsFor.current === key) return;
    let disposed = false;
    void window.workbench
      .invoke<AppSnapshot['providerSkillDiscovery']>('skills:list', { conversationId })
      .then((discovery) => {
        if (disposed) return;
        discoveredSkillsFor.current = key;
        setProviderSkills(discovery?.skills ?? []);
        setProviderSkillDiscovery(discovery);
      })
      .catch((error) => {
        if (!disposed) {
          setProviderSkills([]);
          setProviderSkillDiscovery({
            status: 'unavailable',
            source: 'provider',
            provider: { id: currentAgentId, name: currentAgent?.name ?? currentAgentId },
            skills: [],
            diagnostics: [
              {
                code: 'capability-degraded',
                message: 'Provider Skills 当前不可用；可不登录继续使用其他功能',
              },
            ],
          });
        }
      });
    return () => {
      disposed = true;
    };
  }, [
    loaded,
    workbenchMounted,
    onboardingVisible,
    conversationId,
    currentAgentId,
    settings.workspace,
    skillMenuOpen,
  ]);
  useEffect(() => {
    if (!onboardingVisible && !settingsTab && !showUsage && stickToBottom.current)
      scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'instant' });
  }, [messages, currentBusy, onboardingVisible, settingsTab, showUsage]);

  useEffect(() => {
    if (!browserVisible && browser.inspecting) void action('browser:inspect', { enabled: false });
  }, [browserVisible, browser.inspecting, action]);
  useEffect(() => {
    if (!panels.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setPanelWidth(entry.contentRect.width);
    });
    observer.observe(panels.current);
    return () => observer.disconnect();
  }, [workbenchMounted]);

  // Picking an element keeps the conversation in front; the 元素 tab is opened on purpose.
  useEffect(() => {
    if (browser.selectedElement?.ref) setBrowserVisible(true);
  }, [browser.selectedElement?.ref]);
  useEffect(() => {
    if (browser.elementControls?.revision) {
      setInspectorOpen(true);
      setBrowserVisible(true);
    }
  }, [browser.elementControls?.revision]);
  const requestSource = (element: ElementDetails, changes?: ElementEdit) => {
    setInspectorOpen(false);
    insertMention(
      element,
      changes,
      changes
        ? ['请将 ', ' 的页面预览改动应用到当前项目源码，并验证页面。']
        : ['请在当前项目源码中定位 ', ' ，先说明对应组件和可修改的位置。'],
    );
  };
  const enterLive = async (typed = false) => {
    if (openingVoice.current || archived || setupRequired) return;
    const input = composer.current;
    const panel = isHome && input?.closest('.chat-panel')?.getBoundingClientRect();
    homeVoiceTop.current = panel && panel.height && input
      ? (input.getBoundingClientRect().top - panel.top) / panel.height * 100
      : undefined;
    const enter = (id: string) => {
      if (typed) {
        setInspectorOpen(false);
        setBrowserVisible(true);
        setLiveTextId(id);
      } else {
        setVoiceReview(false);
        setVoiceConversationId(id);
      }
    };
    if (conversationId) return enter(conversationId);
    openingVoice.current = true;
    try {
      const item = await action<Conversation>('conversation:new');
      if (!item) return;
      upsert(item);
      if (viewedConversation.current.draftKey !== draftKey) return;
      const key = JSON.stringify([settings.workspace, item.id]);
      setDrafts(previous => {
        if (!previous[draftKey]) return previous;
        const next = {...previous, [key]: previous[draftKey]};
        delete next[draftKey];
        return next;
      });
      setConversationId(item.id);
      enter(item.id);
    } finally {
      openingVoice.current = false;
    }
  };
  const sendLiveText = async () => {
    if (!liveTyping || (busy && !loginRequest) || sending.current || !liveDraft.trim()) return;
    if (loginRequest) {
      sending.current = true;
      try {
        if (await action<boolean>('agent:login-reply', {
          id: loginRequest.request.id, conversationId, messageId: loginRequest.messageId, text: liveDraft.trim(),
        })) {
          setLiveDrafts(previous => previous[draftKey] === liveDraft ? { ...previous, [draftKey]: '' } : previous);
        }
      } finally {
        sending.current = false;
      }
      return;
    }
    if (!voicePage?.current()) {
      showToast('请等待当前网页就绪，或先结束共享与录制', true);
      return;
    }
    sending.current = true;
    try {
      const result = await action<{ conversationId: string }>('conversation:send', {
        id: conversationId,
        text: liveDraft.trim(),
        livePage: { tabId: voicePage.tabId, epoch: browser.viewport?.epoch, url: browser.url },
      });
      if (result?.conversationId) {
        setLiveDrafts(previous => previous[draftKey] === liveDraft ? { ...previous, [draftKey]: '' } : previous);
        stickToBottom.current = true;
      }
    } finally {
      sending.current = false;
    }
  };
  const leaveLiveText = () => {
    setLiveTextId(undefined);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-live-text-entry]')?.focus());
  };
  const leaveLive = useCallback(() => {
    setVoiceConversationId(undefined);
    setVoiceInCall(false);
    setVoiceReview(false);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-live-entry]')?.focus());
  }, []);
  const newConversation = useCallback(async () => {
    setShowUsage(false);
    setSettingsTab(null);
    const item = await action<Conversation>('conversation:new');
    if (item) {
      upsert(item);
      setConversationId(item.id);
      setInspectorOpen(false);
      stickToBottom.current = true;
      focusComposer();
    }
    return Boolean(item);
  }, [action, upsert]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey) return;
      if (!workbenchMounted || onboardingVisible) {
        if (['n', 'l', 't', 'w', 'k', 'b'].includes(event.key.toLowerCase())) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (event.key.toLowerCase() === 't') {
        event.preventDefault();
        setShowUsage(false);
        setSettingsTab(null);
        setBrowserVisible(true);
        document.querySelector<HTMLButtonElement>('button[aria-label="新建标签页"]')?.click();
        return;
      }
      if (event.key.toLowerCase() === 'w' && browserVisible && browser.activeTabId) {
        event.preventDefault();
        document.querySelector<HTMLButtonElement>('.browser-tab.is-active .tab-close')?.click();
        return;
      }
      if (
        (event.target as HTMLElement)?.classList.contains('browser-keyboard') &&
        event.key.toLowerCase() !== 'l'
      )
        return;
      if (event.key === 'n') {
        event.preventDefault();
        void newConversation();
      }
      if (event.key === 'b') {
        event.preventDefault();
        if (!fullBrowser) setSidebar((value) => !value);
      }
      if (event.key === 'l') {
        event.preventDefault();
        setShowUsage(false);
        setSettingsTab(null);
        setBrowserVisible(true);
        setTimeout(
          () => document.querySelector<HTMLInputElement>('input[aria-label="网页地址"]')?.focus(),
          30,
        );
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [
    newConversation,
    action,
    fullBrowser,
    browserVisible,
    browser.activeTabId,
    workbenchMounted,
    onboardingVisible,
  ]);
  /** While a turn runs, a message is not refused: the host queues it and sends it in turn. */
  const send = async () => {
    const command = field.segments.every((item) => item.type === 'text')
      ? parseComposerCommand(draft)
      : undefined;
    if (command && !images.length && !files.length) {
      await executeCommand(command.command, command.argument);
      return;
    }
    if (
      (!draft.trim() && !images.length && !files.length) ||
      images.some((image) => !image.data) ||
      sending.current ||
      !loaded ||
      setupRequired ||
      !currentAgent?.available ||
      !currentAgent.supported
    )
      return;
    if (images.length && !supportsImages(currentAgentId)) {
      showToast('当前运行时不支持图片，请更换运行时或移除图片', true);
      return;
    }
    setInspectorOpen(false);
    const submission = buildSkillSubmission({
      segments: field.segments,
      picked: [],
      localSkills: skills ?? [],
      providerSkills,
      discovery: providerSkillDiscovery,
    });
    if ('error' in submission) {
      showToast(submission.error, true);
      return;
    }
    // A second Enter before the host has answered would queue the same message twice.
    sending.current = true;
    // The host resolves each token against the live page and builds the element context.
    const result = await action<{ conversationId: string; queued?: string }>('conversation:send', {
      id: conversationId,
      ...submission,
      browserPage: browserVisible ? { tabId: browser.activeTabId, url: browser.url } : undefined,
      images: images.length ? parseImages(images) : undefined,
      ...(files.length ? { files, workspace: settings.workspace } : {}),
      context: mentions.length ? `当前页面：${pageSource(browser.url)}` : undefined,
      mentions: mentions.length
        ? mentions.map(({ token, ref, edit }) => ({ token, ref, ...(edit ? { edit } : {}) }))
        : undefined,
    }).finally(() => {
      sending.current = false;
    });
    if (!result?.conversationId) return;
    if (result.queued && draftEntry) queuedDrafts.current.set(result.queued, draftEntry);
    setDrafts((previous) => {
      const remaining = previous[draftKey];
      if (!remaining || (conversationId && remaining !== draftEntry)) return previous;
      const next = { ...previous };
      delete next[draftKey];
      // While the host assigns the first conversation ID, typing may already have resumed.
      if (remaining !== draftEntry) {
        const assignedKey = JSON.stringify([settings.workspace, result.conversationId]);
        if (next[assignedKey]) return previous;
        next[assignedKey] = remaining;
      }
      return next;
    });
    if (viewedConversation.current.draftKey === draftKey) {
      setConversationId(result.conversationId);
      stickToBottom.current = true;
    }
  };
  /** Takes a queued message back into the field it came from. */
  const editQueued = async (item: QueuedMessage) => {
    if (draft.trim() || images.length || files.length) {
      showToast('输入框里还有内容，发送或清空后再取回这条消息', true);
      return;
    }
    const saved = queuedDrafts.current.get(item.id);
    const removed = await action<boolean>('queue:remove', { id: item.id });
    if (removed === undefined) return;
    if (!removed) {
      showToast('这条消息已经发出');
      return;
    }
    setDrafts((previous) => ({
      ...previous,
      [JSON.stringify([settings.workspace, item.conversationId])]: saved ?? {
        text: item.text,
        field: fieldFromText(item.text),
        files: item.files,
      },
    }));
    // After a reload only the words are left.
    if (!saved && item.images) showToast('图片没有一起取回，请重新添加', true);
    requestAnimationFrame(focusComposer);
  };
  const analyze = async (id: string) => {
    // The conversation in view goes along: a recording of what it drew on the page is answered there.
    const result = await action<{ conversationId: string }>('recording:analyze', { id, conversationId });
    if (result) {
      setConversationId(result.conversationId);
      stickToBottom.current = true;
    }
  };
  const refreshAgents = async () => {
    setRefreshing(true);
    const result = await action<AgentInfo[]>('agents:refresh');
    if (result) {
      setAgents(result);
      refreshCodexUpdate();
    }
    setRefreshing(false);
  };
  const workspace = async () => {
    const result = await action<Settings>('settings:workspace');
    if (result) {
      if (result.workspace !== settings.workspace) {
        clearDraft();
        const snapshot = await action<AppSnapshot>('app:snapshot');
        if (snapshot) setSkills(snapshot.skills ?? []);
      }
      setSettings(result);
      await newConversation();
    }
  };
  const setupFeishu = async () => {
    setConnecting(true);
    const result = await action<FeishuState>('feishu:setup');
    if (result) setFeishu(result);
    setConnecting(false);
  };
  const selectBrowser = async () => {
    const result = await action<Settings>('settings:browser');
    if (result) setSettings(result);
  };
  const browserConnected = browser.status === 'ready' && web.status === 'ready';
  const browserConnecting =
    retryingBrowser || browser.status === 'starting' || web.status === 'starting';
  const retryBrowser = async () => {
    if (busy || browserConnecting || browserConnected) return;
    setRetryingBrowser(true);
    try {
      await action('web:connect');
    } finally {
      setRetryingBrowser(false);
    }
  };
  const selectAgent = async (id: string) => {
    if (busy || switchingAgent) return;
    if (id === currentAgentId) {
      setAgentMenu(false);
      return;
    }
    setSwitchingAgent(true);
    const result =
      conversation && !conversation.messages.length && !conversation.agentSessionId
        ? await action<Conversation>('conversation:agent', {
            conversationId: conversation.id,
            agent: id,
          })
        : await action<Conversation>('conversation:new', { agent: id });
    if (result) {
      upsert(result);
      setConversationId(result.id);
      setProviderSkillDiscovery(undefined);
      setInspectorOpen(false);
    }
    setAgentMenu(false);
    setSwitchingAgent(false);
  };
  const selectDefaultAgent = async (id: string) => {
    if (busy || savingDefaultAgent || id === settings.agent) return;
    setSavingDefaultAgent(true);
    const result = await action<Settings>('settings:agent', { id });
    if (result) setSettings(result);
    setSavingDefaultAgent(false);
  };
  const openOnboarding = async () => {
    if (openingOnboarding) return;
    setOpeningOnboarding(true);
    const next = await action<OnboardingState>('onboarding:open');
    if (next) {
      acceptOnboardingState(next);
      setSearchOpen(false);
      setAgentMenu(false);
      setInitialOnboarding(false);
      setOnboardingVisible(true);
    }
    setOpeningOnboarding(false);
  };
  const exitOnboarding = async (next: OnboardingState) => {
    acceptOnboardingState(next);
    let workspacePath = next.workspace.path;
    try {
      const snapshot = await window.workbench.invoke<AppSnapshot>('app:snapshot');
      workspacePath = snapshot.settings.workspace;
      setSettings(snapshot.settings);
      setAgents(snapshot.agents);
      setSkills(snapshot.skills ?? []);
      setBrowser(snapshot.browser);
      setWeb(snapshot.web ?? { status: 'stopped' });
      lastFrame.current = snapshot.browserFrame ?? lastFrame.current;
      if (snapshot.onboarding) acceptOnboardingState(snapshot.onboarding);
    } catch (error) {
      setSettings((previous) => ({
        ...previous,
        workspace: workspacePath,
        workspaceMode: next.workspace.mode,
      }));
      showToast(errorText(error), true);
    }
    if (workspacePath !== settings.workspace) {
      setConversationId(
        conversations.find(
          (item) => !isArchived(item) && (!item.workspace || item.workspace === workspacePath),
        )?.id,
      );
      clearDraft();
      setInspectorOpen(false);
    }
    setWorkbenchMounted(true);
    if (initialOnboarding) {
      setSettingsTab(null);
      setShowUsage(false);
      setBrowserVisible(next.status === 'complete' && next.browser.status === 'ready');
      if (next.status === 'complete') {
        setOnboardingTransition(true);
        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
          await new Promise((resolve) => setTimeout(resolve, 650));
      }
    }
    setOnboardingVisible(false);
    setOnboardingTransition(false);
  };
  const openSettings = (tab: SettingsTab) => {
    setShowUsage(false);
    setSettingsTab(tab);
  };
  const openUsage = () => {
    setSettingsTab(null);
    setShowUsage(true);
  };
  const executeCommand = async (command: ComposerCommand, argument = '') => {
    if (['model', 'agent', 'new'].includes(command.name) && busy) {
      showToast('当前任务结束后再切换对话或执行配置', true);
      return;
    }
    if (argument && !['model', 'agent', 'settings', 'browser'].includes(command.name)) {
      showToast(`/${command.name} 不需要参数`, true);
      return;
    }
    if (command.name === 'new') {
      if (!(await newConversation())) return;
    }
    if (command.name === 'agent') {
      if (argument) {
        const target = agents.find(
          (agent) => agent.id === argument && agent.available && agent.supported,
        );
        if (!target) {
          showToast('没有找到可用 Agent，请从菜单选择', true);
          return;
        }
        await selectAgent(target.id);
      } else setAgentMenu(true);
    }
    if (command.name === 'model') {
      if (argument) {
        const models = await action<import('../shared/usage').ModelOption[]>('models:list', {
          conversationId,
          agent: currentAgentId,
        });
        const target = models?.find((model) => model.model === argument || model.name === argument);
        if (!target) {
          showToast('当前 CLI 不支持这个模型，请从模型列表选择', true);
          return;
        }
        const next = await action<Settings>('settings:model', {
          conversationId,
          agent: currentAgentId,
          model: target.model,
        });
        if (!next) return;
        setSettings(next);
      } else setModelMenuRequest((value) => value + 1);
    }
    if (command.name === 'skills' || command.name === 'mcp') openSettings(command.name);
    if (command.name === 'settings') {
      const tab = argument || 'agent';
      if (!['agent', 'browser', 'feishu', 'learning', 'skills', 'mcp', 'sandbox', 'voice'].includes(tab)) {
        showToast('没有这个设置分类，请使用 /help 查看', true);
        return;
      }
      openSettings(tab as SettingsTab);
    }
    if (command.name === 'usage') openUsage();
    if (command.name === 'browser') {
      if (argument && !['show', 'hide'].includes(argument)) {
        showToast('使用 /browser show 或 /browser hide', true);
        return;
      }
      setBrowserVisible(argument !== 'hide');
    }
    if (command.name === 'stop') {
      if (!busy) {
        showToast('当前没有正在执行的任务');
        return;
      }
      await action('conversation:stop');
    }
    if (command.name === 'help') setCommandHelp(true);
    tokens.close();
    clearDraft();
  };
  const useSkill = (name: string, source: 'local' | 'provider') => {
    if (skillUnavailable(name)) return;
    const item = slashAllSkills(skills ?? [], providerSkills, providerSkillDiscovery, '').find(
      (skill) => skill.name === name && (skill.source === 'provider') === (source === 'provider'),
    );
    if (!item) return;
    const at = field.caretPosition;
    const next = field.replaceRangeWithSegments(
      at,
      at,
      [skillReference(item), { type: 'text', text: ' ' }],
      false,
    );
    setSettingsTab(null);
    requestAnimationFrame(() => {
      if (viewedConversation.current.draftKey !== draftKey) return;
      focusComposer();
      storeField(next);
    });
  };
  const refreshSkills = async () => {
    const view = viewedConversation.current;
    const [local, provider] = await Promise.all([
      action<import('../shared/skills').SkillDiscovery>('skills:local'),
      action<AppSnapshot['providerSkillDiscovery']>('skills:list', { conversationId }),
    ]);
    if (
      viewedConversation.current.id !== view.id ||
      viewedConversation.current.workspace !== view.workspace ||
      viewedConversation.current.agent !== view.agent
    )
      return;
    if (local) setSkills(local.skills);
    if (provider) {
      setProviderSkills(provider.skills);
      setProviderSkillDiscovery(provider);
    }
  };
  const selectConversation = (id: string | undefined) => {
    setShowUsage(false);
    setSettingsTab(null);
    setConversationId(id);
    stickToBottom.current = true;
  };
  const rowKey = (item: { id?: string }) => item.id ?? 'unsent-draft';
  /** 这一行离开列表后接手键盘焦点的相邻对话：优先下一行，其次上一行。 */
  const neighborKey = (id: string) => {
    const index = sidebarConversations.findIndex((item) => item.id === id);
    const neighbor = sidebarConversations[index + 1] ?? sidebarConversations[index - 1];
    return neighbor && rowKey(neighbor);
  };
  /** 被操作的那一行消失后焦点会落到页面之外：交给相邻的对话，没有就交给“新对话”。 */
  const focusConversationRow = (key?: string) => {
    if (document.activeElement !== document.body) return;
    const nav = document.querySelector<HTMLElement>('.athena-sidebar');
    const row = key
      ? nav?.querySelector<HTMLElement>(
          `.conversation-row[data-conversation="${CSS.escape(key)}"] .conversation-link`,
        )
      : undefined;
    (
      row ??
      nav?.querySelector<HTMLElement>('.conversation-link') ??
      nav?.querySelector<HTMLElement>('.new-conversation')
    )?.focus();
  };
  /** 归档或恢复一段对话，以宿主保存后的结果为准。 */
  const setArchived = async (item: Conversation, archive: boolean) => {
    const next = neighborKey(item.id);
    const result = await action<Conversation>('conversation:archive', {
      conversationId: item.id,
      archived: archive,
    });
    if (!result) return;
    flushSync(() => {
      upsert(result);
      if (archive) setConversationId((previous) => (previous === item.id ? undefined : previous));
      else {
        setShowArchived(false);
        selectConversation(result.id);
      }
    });
    if (archive) focusConversationRow(next);
    else focusComposer();
    showToast(archive ? '已归档对话' : '已恢复对话');
  };
  /** 确认后才删除 Athena 保存的这段记录；宿主拒绝时这一行原样保留。 */
  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    const { id } = deleteTarget;
    const next = neighborKey(id);
    setDeleting(true);
    const deleted = await action<boolean>('conversation:delete', { conversationId: id });
    flushSync(() => {
      setDeleting(false);
      setDeleteTarget(undefined);
      if (!deleted) return;
      setConversations((previous) => previous.filter((item) => item.id !== id));
      setConversationId((previous) => (previous === id ? undefined : previous));
    });
    if (!deleted) return;
    focusConversationRow(next);
    showToast('已删除对话');
  };
  const showCurrentPage = () => {
    if (!draft.trim()) setDraft('检查当前页面的主要内容和可交互元素。');
    setBrowserVisible(true);
    focusComposer();
  };
  const selectPageElement = () => {
    setBrowserVisible(true);
    void action('browser:inspect', { enabled: true });
  };
  const recordPage = () => {
    setBrowserVisible(true);
    void action('recording:start');
  };
  const openLink = (url: string) => void action('shell:openExternal', { url });
  const openConversationLink = useCallback(
    async (url: string) => {
      try {
        const target = new URL(url);
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password)
          throw new Error('请使用不含凭据的 HTTP 或 HTTPS 链接');
      } catch {
        showToast('这不是可打开的网页链接', true);
        return;
      }
      setBrowserVisible(true);
      if (browser.status !== 'ready') {
        const started = await action<BrowserState>('browser:start');
        if (started?.status !== 'ready') return;
      }
      await action('browser:new-tab', { url });
    },
    [action, browser.status, showToast],
  );

  // Each arrival at a view flips its marker, which restarts the shared page-enter animation.
  const viewKey = settingsTab ? 'settings' : showUsage ? 'usage' : `conversation:${conversationId ?? ''}`;
  const arrival = useRef({ view: viewKey, tab: settingsTab, viewTurn: false, tabTurn: false });
  if (arrival.current.view !== viewKey) {
    // A draft that has just been sent gets its id: the same page, not a new one.
    const sent = arrival.current.view === 'conversation:' && viewKey.startsWith('conversation:');
    if (!sent) arrival.current.viewTurn = !arrival.current.viewTurn;
    arrival.current.view = viewKey;
  }
  if (arrival.current.tab !== settingsTab) {
    if (settingsTab) arrival.current.tabTurn = !arrival.current.tabTurn;
    arrival.current.tab = settingsTab;
  }
  const viewEnter = arrival.current.viewTurn ? 'a' : 'b';
  const tabEnter = arrival.current.tabTurn ? 'a' : 'b';
  const settingsWorkspace = settingsTab ? (
    <section className="settings-workspace" aria-label="设置">
      <Tabs
        variant="secondary"
        orientation={panelWidth < 600 ? 'horizontal' : 'vertical'}
        align="start"
        selectedKey={settingsTab || 'agent'}
        onSelectionChange={(key) => setSettingsTab(key as SettingsTab)}
        className="settings-tab-layout"
      >
        <Tabs.List aria-label="设置分类" className="settings-tabs">
          <Tabs.Tab id="agent">
            <Icon icon={TerminalIcon} size={15} />
            本机 Agent
          </Tabs.Tab>
          <Tabs.Tab id="browser">
            <Icon icon={EarthIcon} size={15} />
            浏览器
          </Tabs.Tab>
          <Tabs.Tab id="voice">
            <Icon icon={Mic01Icon} size={15} />
            语音
          </Tabs.Tab>
          <Tabs.Tab id="skills">
            <Icon icon={AiBookIcon} size={15} />
            Skills
          </Tabs.Tab>
          <Tabs.Tab id="mcp">
            <Icon icon={Link02Icon} size={15} />
            MCP
          </Tabs.Tab>
          <Tabs.Tab id="sandbox">
            <Icon icon={CubeIcon} size={15} />
            沙箱
          </Tabs.Tab>
          <Tabs.Tab id="feishu">
            <Icon icon={Link02Icon} size={15} />
            飞书
          </Tabs.Tab>
          <Tabs.Tab id="learning">
            <Icon icon={BookOpen01Icon} size={15} />
            记忆
          </Tabs.Tab>
        </Tabs.List>
        <div className="settings-body t-page" data-enter={tabEnter}>
          {settingsTab === 'voice' && (
              <Tabs.Panel id="voice"><VoiceSettings managedCall={voiceInCall} /></Tabs.Panel>
          )}
          {settingsTab === 'skills' && (
            <Tabs.Panel id="skills">
              <SkillsSettings
                key={settings.workspace}
                busy={busy}
                conversationId={conversationId}
                local={skills ?? []}
                provider={providerSkills}
                discovery={providerSkillDiscovery}
                selected={chosenSkills}
                onUse={useSkill}
                onRefresh={refreshSkills}
              />
            </Tabs.Panel>
          )}
          {settingsTab === 'mcp' && (
            <Tabs.Panel id="mcp">
              <McpSettings key={settings.workspace} busy={busy} />
            </Tabs.Panel>
          )}
          {settingsTab === 'sandbox' && (
            <Tabs.Panel id="sandbox">
              <SandboxSettings
                conversations={new Map(conversations.map((item) => [item.id, item.title]))}
              />
            </Tabs.Panel>
          )}
          {settingsTab === 'agent' && (
            <Tabs.Panel id="agent">
              <div className="settings-section-heading">
                <div>
                  <h3>运行时配置</h3>
                  <p>沿用本机 CLI 的登录与模型服务配置。</p>
                </div>
                <ActionButton
                  className="icon-button"
                  aria-label="刷新 Agent 列表"
                  title="刷新"
                  isDisabled={refreshing || savingDefaultAgent}
                  onPress={() => void refreshAgents()}
                >
                  <Icon icon={RefreshCwIcon} size={16} className={refreshing ? 'spin' : ''} />
                </ActionButton>
              </div>
              <Card className="agent-connection-card" aria-label="当前运行时">
                <Card.Content>
                  <p className="runtime-scope">{conversation ? '当前对话' : '新对话将使用'}</p>
                  <div className="agent-connection-heading">
                    <AgentIcon agent={currentAgentId} size={28} />
                    <h4>{currentAgent?.name || currentAgentId}</h4>
                    <span className="small-badge">{agentStatus}</span>
                    {currentAgent?.available && (
                      <ActionButton
                        size="sm"
                        variant="secondary"
                        onPress={() => void action('runtime:open-native', { conversationId })}
                      >
                        <Icon icon={TerminalIcon} size={14} />
                        打开原生会话
                      </ActionButton>
                    )}
                    <Dropdown>
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label="切换当前运行时"
                        isDisabled={busy || refreshing || switchingAgent}
                        isPending={switchingAgent}
                      >
                        切换
                        <Icon icon={ArrowDown01Icon} className="picker-chevron" size={12} />
                      </Button>
                      <Dropdown.Popover placement="bottom end" className="agent-menu">
                        <Dropdown.Menu
                          aria-label="切换当前运行时"
                          onAction={(key) => void selectAgent(String(key))}
                        >
                          {agents.map((agent) => (
                            <Dropdown.Item
                              key={agent.id}
                              id={agent.id}
                              textValue={agent.name}
                              isDisabled={
                                busy ||
                                switchingAgent ||
                                !agent.available ||
                                !agent.supported ||
                                agent.id === currentAgentId
                              }
                            >
                              <AgentIcon agent={agent.id} size={22} />
                              <Label>{agent.name}</Label>
                              {agent.id === currentAgentId && <Icon icon={Tick02Icon} size={14} />}
                            </Dropdown.Item>
                          ))}
                        </Dropdown.Menu>
                      </Dropdown.Popover>
                    </Dropdown>
                  </div>
                  {conversation && <p className="runtime-conversation">{conversation.title}</p>}
                  {(conversation?.messages.length || conversation?.agentSessionId) && (
                    <p className="runtime-switch-hint">切换后新建对话，当前记录保留。</p>
                  )}
                  {conversation && (
                    <div className="settings-value-row">
                      <span>下次任务模型</span>
                      {currentAgent?.available && currentAgent.supported ? (
                        <ModelPicker
                          key={JSON.stringify([currentAgentId, conversationId])}
                          settings={conversationSettings}
                          conversationId={conversationId}
                          busy={busy}
                          connectionReady={currentConnection?.status === 'ready'}
                          onChange={setSettings}
                        />
                      ) : (
                        <span>{currentSelection?.model || '沿用 CLI 默认配置'}</span>
                      )}
                    </div>
                  )}
                  {currentAgentId === 'codex' && (
                    <div className="codex-permissions">
                      <div className="settings-value-row">
                        <span>Codex 权限</span>
                        <ChoiceSelect
                          label="Codex 权限模式"
                          value={approvalMode}
                          isDisabled={busy || savingPermissions || refreshing || switchingAgent}
                          options={[
                            { value: 'follow', label: '跟随 Codex' },
                            { value: 'confirm', label: '严格确认' },
                            { value: 'bypass', label: 'Bypass · 完全访问' },
                            ...(approvalMode === 'legacy' ? [{ value: 'legacy', label: '旧版免确认' }] : []),
                          ]}
                          onChange={async mode => {
                            if (mode === approvalMode || savingPermissions) return;
                            setSavingPermissions(true);
                            try {
                              const next = await action<Settings>('settings:codex-approval', { mode });
                              if (next) setSettings(next);
                            } finally {
                              setSavingPermissions(false);
                            }
                          }}
                        />
                      </div>
                      <p className="settings-card-caption" role="status">
                        {permissions && currentConnection.status === 'ready'
                          ? `当前连接 · ${permissions.approval} · ${permissions.sandbox}`
                          : currentConnection?.status === 'error' ? '连接失败，未确认当前权限'
                          : currentConnection?.status === 'starting' ? '正在核对 Codex 权限…' : '等待 Codex 返回权限'}
                      </p>
                      <p className="settings-card-caption">
                        {approvalMode === 'bypass'
                          ? '本机 Codex 可直接执行命令、修改文件、读写网页、上传文件、写入已连接服务和推送分支。只在可信环境开启。'
                          : approvalMode === 'legacy'
                            ? '继续使用旧版免确认和自动收尾。切换后按新模式执行。'
                            : approvalMode === 'confirm'
                              ? '使用只读沙箱。网页脚本、上传和外部写入先询问你。'
                              : hostScope === 'page'
                                ? '当前页脚本可直接运行，也可向网站提交数据。跨页脚本、文件上传、MCP 写入和仓库操作仍需确认。'
                                : hostScope === 'tools'
                                  ? '当前策略允许脚本、文件上传、已连接服务写入和分支推送，不再弹出工具确认。'
                                  : '按 Codex 实际权限执行。需要确认时再询问你。'}
                        {busy ? ' 任务结束后可切换。' : ''}
                      </p>
                    </div>
                  )}
                  {latestAssistant && (
                    <div className="settings-value-row runtime-execution-model">
                      <span>
                        {latestAssistant.status === 'streaming' ? '本轮执行模型' : '最近执行模型'}
                      </span>
                      <span>
                        {executionModel?.model || 'CLI 未报告'}
                        {executionModel?.model && executionModel.effort && (
                          <span className="runtime-effort">
                            {effortName(executionModel.effort)}
                          </span>
                        )}
                      </span>
                    </div>
                  )}
                  <div className="settings-value-row">
                    <span>CLI 版本</span>
                    <div className="cli-version-value">
                      <span>{currentAgent?.version || '未检测到版本'}</span>
                      {currentAgentId === 'codex' && codexUpdate && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => openLink(codexUpdate.releaseUrl)}
                        >
                          <span>查看更新说明</span>
                          <Icon icon={ArrowUpRight01Icon} size={13} />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="settings-value-row">
                    <span>登录与服务</span>
                    <span>由 {currentAgent?.name || currentAgentId} 管理</span>
                  </div>
                  <div className="runtime-path">
                    <span>CLI 位置</span>
                    <code>{currentAgent?.path || '未检测到可执行文件'}</code>
                  </div>
                  {currentAgent?.detail && (
                    <p className="settings-agent-detail">{currentAgent.detail}</p>
                  )}
                  {currentConnection?.status === 'error' && currentConnection.message && (
                    <div className="inline-error" role="alert">
                      {currentConnection.message}
                    </div>
                  )}
                </Card.Content>
              </Card>
              <section className="runtime-defaults" aria-label="新对话默认配置">
                <h4 className="settings-subheading">新对话默认配置</h4>
                <p className="settings-card-caption">
                  默认运行时用于新对话；未单独选模型的对话沿用默认模型。
                </p>
                <div className="settings-value-row">
                  <span>默认运行时</span>
                  <ChoiceSelect
                    label="新对话默认运行时"
                    value={settings.agent}
                    options={agents.map((agent) => ({
                      value: agent.id,
                      label: `${agent.name}${!agent.available ? ' · 未安装或启动异常' : !agent.supported ? ' · 暂不可用' : ''}`,
                      disabled: !agent.available || !agent.supported,
                    }))}
                    isDisabled={busy || refreshing || savingDefaultAgent}
                    placeholder={defaultAgent?.name || settings.agent}
                    onChange={(id) => void selectDefaultAgent(id)}
                  />
                </div>
                <div className="settings-value-row">
                  <span>默认模型与推理强度</span>
                  {defaultAgent?.available && defaultAgent.supported ? (
                    <ModelPicker
                      key={settings.agent}
                      settings={settings}
                      busy={busy || savingDefaultAgent}
                      onChange={setSettings}
                    />
                  ) : (
                    <span>运行时可用后可配置</span>
                  )}
                </div>
              </section>
              <Card className="learning-switch-card">
                <Card.Content>
                  <Switch
                    aria-label="快速页面初稿"
                    isSelected={settings.pagePreview === true}
                    isDisabled={busy}
                    onChange={(enabled) =>
                      void action<Settings>('settings:page-preview', { enabled }).then((next) => {
                        if (next) setSettings(next);
                      })
                    }
                  >
                    <Switch.Content>
                      <span className="learning-switch-text">
                        <strong>快速页面初稿</strong>
                        <small>
                          本机 Claude 可用时，由 Sonnet 并行生成首屏，当前 Agent
                          继续完善。会增加一次模型调用，计入用量。
                        </small>
                      </span>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                    </Switch.Content>
                  </Switch>
                </Card.Content>
              </Card>
              <Card className="learning-switch-card">
                <Card.Content>
                  <Switch
                    aria-label="快改外观"
                    isSelected={settings.quickEdit !== false}
                    isDisabled={busy}
                    onChange={(enabled) =>
                      void action<Settings>('settings:quick-edit', { enabled }).then((next) => {
                        if (next) setSettings(next);
                      })
                    }
                  >
                    <Switch.Content>
                      <span className="learning-switch-text">
                        <strong>快改外观</strong>
                        <small>
                          只改一个元素外观的请求（如「把这个按钮改成蓝色」），由本机 Claude
                          的快模型依据页面摘要直接改好，通常 3 到 5 秒；拿不准时仍交给当前
                          Agent。计入用量。
                        </small>
                      </span>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                    </Switch.Content>
                  </Switch>
                </Card.Content>
              </Card>
              <Card className="learning-switch-card">
                <Card.Content>
                  <Switch
                    aria-label="语音用快模型"
                    isSelected={settings.spokenModel !== false}
                    isDisabled={busy}
                    onChange={(enabled) =>
                      void action<Settings>('settings:spoken-model', { enabled }).then((next) => {
                        if (next) setSettings(next);
                      })
                    }
                  >
                    <Switch.Content>
                      <span className="learning-switch-text">
                        <strong>语音用快模型</strong>
                        <small>
                          通话里交给 Claude Code 的请求用 Sonnet、低思考处理，每一步更快；打字的请求和业务知识包的页面仍用所选模型。
                        </small>
                      </span>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                    </Switch.Content>
                  </Switch>
                </Card.Content>
              </Card>
              {currentAgentId !== 'codex' && (
                <Card className="learning-switch-card">
                  <Card.Content>
                    <Switch
                      aria-label="免确认"
                      isSelected={settings.unattended === true}
                      isDisabled={busy}
                      onChange={(enabled) =>
                        void action<Settings>('settings:unattended', { enabled }).then((next) => {
                          if (next) setSettings(next);
                        })
                      }
                    >
                      <Switch.Content>
                        <span className="learning-switch-text">
                          <strong>免确认</strong>
                          <small>
                            Agent 请求的权限一律放行，登记仓库、推送分支等确认卡自动通过，任务中途不再等你点击。
                            Agent 可以不经询问在本机执行命令和修改文件，只在信任当前任务时开启。
                          </small>
                        </span>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                      </Switch.Content>
                    </Switch>
                  </Card.Content>
                </Card>
              )}
              <details className="runtime-installations">
                <summary>本机 CLI 检测详情</summary>
                <div className="agent-settings-list">
                  {agents.map((agent) => (
                    <div className="agent-setting-row" key={agent.id}>
                      <div className="integration-icon agent-brand-tile">
                        <AgentIcon agent={agent.id} size={25} />
                      </div>
                      <div>
                        <strong>{agent.name}</strong>
                        <p>{agent.path ? agent.version || '已找到可执行文件' : '未检测到安装'}</p>
                        {agent.path && <small title={agent.path}>{agent.path}</small>}
                        {agent.detail && <p className="agent-detail">{agent.detail}</p>}
                        {agent.id === 'codex' && currentAgentId !== 'codex' && codexUpdate && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onPress={() => openLink(codexUpdate.releaseUrl)}
                          >
                            查看更新说明
                            <Icon icon={ArrowUpRight01Icon} size={13} />
                          </Button>
                        )}
                      </div>
                      <span className="small-badge">
                        {agent.available
                          ? agent.supported
                            ? '已检测'
                            : '暂不可用'
                          : agent.path
                            ? '启动异常'
                            : '未安装'}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="settings-note">安装或更新 CLI 后点击刷新，重新检测本机运行时。</p>
                <NativeCliMenu onAction={action} />
              </details>
              <Card className="settings-workspace-card">
                <Card.Content>
                  <Icon icon={Folder01Icon} size={20} />
                  <div>
                    <span>项目文件夹（可选）</span>
                    <strong>
                      {settings.workspaceMode === 'personal'
                        ? '未绑定项目文件夹'
                        : settings.workspace || '尚未选择工作目录'}
                    </strong>
                  </div>
                  <ActionButton variant="secondary" onPress={() => void workspace()}>
                    {settings.workspaceMode === 'personal' ? '选择项目文件夹' : '更换工作目录'}
                  </ActionButton>
                </Card.Content>
              </Card>
              {pendingExternalConnections.length > 0 && (
                <Card className="settings-workspace-card" aria-label="外部连接审批">
                  <Card.Content>
                    <div>
                      <span>外部 Agent 连接</span>
                      {pendingExternalConnections.map((connection) => (
                        <div key={connection.id}>
                          <strong>
                            {connection.agent.name} · {connection.requestedMode}
                          </strong>
                          {connection.status === 'pending' ? (
                            <>
                              <ActionButton
                                onPress={() =>
                                  void action('mcp:connection', {
                                    id: connection.id,
                                    operation: 'approve',
                                  })
                                }
                              >
                                批准
                              </ActionButton>
                              <ActionButton
                                variant="secondary"
                                onPress={() =>
                                  void action('mcp:connection', {
                                    id: connection.id,
                                    operation: 'reject',
                                  })
                                }
                              >
                                拒绝
                              </ActionButton>
                            </>
                          ) : connection.status === 'approved' ? (
                            <ActionButton
                              variant="secondary"
                              onPress={() =>
                                void action('mcp:connection', {
                                  id: connection.id,
                                  operation: 'revoke',
                                })
                              }
                            >
                              撤销
                            </ActionButton>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </Card.Content>
                </Card>
              )}
              <ActionButton
                className="text-button onboarding-reopen"
                isDisabled={openingOnboarding}
                onPress={() => void openOnboarding()}
              >
                {setupRequired ? '继续首次准备' : '重新查看引导'}
              </ActionButton>
            </Tabs.Panel>
          )}
          {settingsTab === 'browser' && (
            <Tabs.Panel id="browser" className="integration-settings-panel">
              <div className="integration-heading">
                <div className="integration-icon large">
                  <Icon icon={EarthIcon} size={24} />
                </div>
                <div>
                  <h3>{browser.nativeView ? '内置 Chromium' : 'Chrome'}</h3>
                  <p>在当前工作区中浏览、操作和记录网页。</p>
                </div>
                <span
                  role="status"
                  className={`small-badge ${browserConnected ? 'success' : ''}`}
                >
                  {browserConnected
                    ? '已连接'
                    : browserConnecting
                      ? '连接中'
                      : browser.status === 'ready'
                        ? '网页工具未连接'
                        : browser.binaryPath
                          ? '已安装，未连接'
                          : '未连接'}
                </span>
              </div>
              <Card className="learning-switch-card">
                <Card.Content>
                  <Switch
                    aria-label="原生网页视图"
                    isSelected={settings.nativeBrowser !== false}
                    onChange={(enabled) =>
                      void action<Settings>('settings:native-browser', { enabled }).then((next) => {
                        if (next) setSettings(next);
                      })
                    }
                  >
                    <Switch.Content>
                      <span className="learning-switch-text">
                        <strong>原生网页视图</strong>
                        <small>
                          在工作区直接滚动、输入和拖放。关闭后使用原来的 Chrome 登录环境。
                          {Boolean(browser.nativeView) !== (settings.nativeBrowser !== false)
                            ? '重启 Athena 后切换。' : '更改后重启生效。'}
                        </small>
                      </span>
                      <Switch.Control><Switch.Thumb /></Switch.Control>
                    </Switch.Content>
                  </Switch>
                </Card.Content>
              </Card>
              <div className="setting-detail">
                <label>兼容模式的 Chrome 位置</label>
                <p className="file-path">
                  {browser.binaryPath || settings.browserPath || '尚未找到 Chrome'}
                </p>
                <div className="button-row">
                  {!browserConnected && (browser.binaryPath || browser.status === 'ready') && (
                    <ActionButton
                      className="primary-button"
                      isDisabled={browserConnecting || busy}
                      onPress={() => void retryBrowser()}
                    >
                      <Icon icon={RefreshCwIcon} size={14} />
                      重新连接
                    </ActionButton>
                  )}
                  <ActionButton
                    className="secondary-button"
                    isDisabled={browserConnecting || busy}
                    onPress={() => void selectBrowser()}
                  >
                    <Icon icon={FolderOpenIcon} size={14} />
                    选择 Chrome
                  </ActionButton>
                </div>
              </div>
              {browser.error && <div className="inline-error">{browser.error}</div>}
              {web.error && <div className="inline-error">{web.error}</div>}
              {web.status === 'error' && (
                <ActionButton className="secondary-button" onPress={() => void openOnboarding()}>
                  继续准备
                </ActionButton>
              )}
              <div className="settings-note">
                两种模式分别保存网站登录状态。首次切换后，部分网站需要重新登录。
              </div>
              <ActionButton
                className="text-button"
                onPress={() => openLink('https://www.google.com/chrome/')}
              >
                <Icon icon={ArrowUpRight01Icon} size={14} />
                前往 Chrome 官网
              </ActionButton>
            </Tabs.Panel>
          )}
          {settingsTab === 'feishu' && (
            <Tabs.Panel id="feishu" className="integration-settings-panel">
              <section className="settings-section" aria-label="知识库资料">
                <h3>知识库资料</h3>
                <p>保存资料入口后，可以直接让我检索规范、准备项目和构建应用。</p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void action<Settings>('settings:knowledge', { root_url: knowledgeRoot }).then(
                      (next) => {
                        if (next) {
                          setSettings(next);
                          showToast('知识库入口已保存');
                        }
                      },
                    );
                  }}
                >
                  <label>
                    飞书知识库或文档链接
                    <Input
                      aria-label="飞书知识库入口"
                      value={knowledgeRoot}
                      onChange={(event) => setKnowledgeRoot(event.target.value)}
                      placeholder="https://…feishu.cn/wiki/…"
                    />
                  </label>
                  <ActionButton type="submit" className="secondary-button">
                    保存知识库入口
                  </ActionButton>
                </form>
                <p className="settings-note">
                  资料读取使用本机 lark-cli 的用户授权；机器人配对不会授予文档访问权限。
                </p>
              </section>
              <div className="integration-heading">
                <div className="integration-icon large">
                  <Icon icon={Link02Icon} size={24} />
                </div>
                <div>
                  <h3>把任务带到飞书</h3>
                  <p>私聊专用机器人，查看结果或继续当前任务。</p>
                </div>
                <span className={`small-badge ${connected ? 'success' : ''}`}>
                  {connected
                    ? '已配对'
                    : feishu.status === 'connected'
                      ? '等待配对'
                      : feishu.status === 'connecting'
                        ? '连接中'
                        : feishu.status === 'restoring'
                          ? '恢复中'
                          : '未连接'}
                </span>
              </div>
              {feishu.status === 'restoring' ? (
                <div className="feishu-paired">
                  <Icon icon={Loading02Icon} size={26} className="spin" />
                  <h4>正在恢复飞书连接</h4>
                  <p>如果 macOS 显示钥匙串授权提示，请核对应用名称后完成确认。</p>
                </div>
              ) : feishu.status === 'error' && feishu.restoreFailed ? (
                <div className="feishu-paired">
                  <Icon icon={ShieldCheckIcon} size={28} />
                  <h4>暂时无法读取飞书配置</h4>
                  <p>原有配置不会被覆盖。检查系统授权和存储目录后，可以重试恢复。</p>
                  <ActionButton
                    className="primary-button"
                    onPress={() => void action('feishu:restore')}
                  >
                    <Icon icon={RefreshCwIcon} size={14} />
                    重试恢复连接
                  </ActionButton>
                </div>
              ) : feishu.status === 'configuring' || feishu.setupQr ? (
                <div className="feishu-setup">
                  {feishu.setupQr ? (
                    <img src={feishu.setupQr} alt="飞书应用授权二维码" />
                  ) : (
                    <Icon icon={Loading02Icon} size={32} className="spin" />
                  )}
                  <div>
                    <strong>使用飞书扫码</strong>
                    <p>
                      选择已有机器人，并确认接收私聊与回复消息的权限。已有应用配置可能发生变化，请核对授权页后确认。
                    </p>
                    <div className="button-row flex-wrap">
                      {feishu.setupUrl && (
                        <ActionButton
                          className="text-button"
                          onPress={() => openLink(feishu.setupUrl!)}
                        >
                          在浏览器中打开
                          <Icon icon={ArrowUpRight01Icon} size={13} />
                        </ActionButton>
                      )}
                      <ActionButton
                        className="text-button cancel-setup"
                        onPress={() => void action('feishu:disconnect')}
                      >
                        取消授权
                      </ActionButton>
                    </div>
                  </div>
                </div>
              ) : feishu.status === 'connected' ? (
                <div className="feishu-paired">
                  <div className="connected-check">
                    <Icon icon={Tick02Icon} size={21} />
                  </div>
                  <h4>{feishu.paired ? '飞书已准备好' : '连接已建立，再完成一次配对'}</h4>
                  {feishu.paired ? (
                    <p>
                      可在私聊中向机器人发起任务，也可在群聊中 @
                      机器人，结果回复到发起任务的会话；飞书任务需要你回答或审核时，机器人会在私聊提醒你。在这里进行的对话不会发到飞书。请保持
                      Mac 在线；回答与审批在 Athena 中完成。
                    </p>
                  ) : (
                    <>
                      <p>向已连接的机器人私聊发送下面这条消息：</p>
                      <ActionButton
                        className="pairing-code"
                        onPress={async () => {
                          const copied = await action<boolean>('app:copy', {
                            text: `绑定 ${feishu.pairingCode}`,
                          });
                          if (copied) showToast('已复制配对消息');
                        }}
                      >
                        <code>绑定 {feishu.pairingCode}</code>
                        <Icon icon={CopyIcon} size={15} />
                      </ActionButton>
                      <small>配对后，仅接受你的任务指令。</small>
                      {feishu.appId && (
                        <ActionButton
                          className="text-button"
                          onPress={() =>
                            openLink(
                              `https://applink.feishu.cn/client/bot/open?appId=${encodeURIComponent(feishu.appId!)}`,
                            )
                          }
                        >
                          打开飞书机器人
                          <Icon icon={ArrowUpRight01Icon} size={13} />
                        </ActionButton>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <div className="feishu-intro">
                  <div className="connection-path">
                    <Icon icon={MessageSquareIcon} size={20} />
                    <span />
                    <Icon icon={CommandIcon} size={20} />
                  </div>
                  <p>
                    {feishu.appId
                      ? '连接已保存的机器人，继续从飞书发起任务。'
                      : '授权并选择已有机器人，从飞书发起网页任务。'}
                  </p>
                  <ActionButton
                    className="primary-button"
                    isDisabled={connecting || feishu.status === 'connecting'}
                    onPress={() => void (feishu.appId ? action('feishu:connect') : setupFeishu())}
                  >
                    {connecting ? (
                      <Icon icon={Loading02Icon} size={15} className="spin" />
                    ) : feishu.appId ? (
                      <Icon icon={Link02Icon} size={15} />
                    ) : (
                      <Icon icon={PlusIcon} size={15} />
                    )}
                    {feishu.appId ? '连接已保存的机器人' : '授权并选择机器人'}
                  </ActionButton>
                  {feishu.appId && (
                    <ActionButton className="text-button" onPress={() => void setupFeishu()}>
                      授权其他机器人
                    </ActionButton>
                  )}
                </div>
              )}
              {feishu.error && <div className="inline-error">{feishu.error}</div>}
              {feishu.appId && (
                <div className="connection-details">
                  <span>{feishu.botName || '应用 ID'}</span>
                  <code>{feishu.appId}</code>
                  {feishu.status === 'connected' && (
                    <ActionButton
                      className="text-button"
                      onPress={() => void action('feishu:disconnect')}
                    >
                      <Icon icon={UnplugIcon} size={13} />
                      断开连接
                    </ActionButton>
                  )}
                </div>
              )}
              {feishu.status !== 'connected' &&
                feishu.status !== 'restoring' &&
                !feishu.restoreFailed &&
                !feishu.hasSavedCredentials && (
                  <details className="manual-connection">
                    <summary>
                      使用已有应用凭据
                      <Icon icon={ArrowDown01Icon} size={14} />
                    </summary>
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        void action<FeishuState>('feishu:configure', {
                          appId: manualAppId.trim(),
                          appSecret: manualSecret.trim(),
                        }).then((result) => {
                          if (result) {
                            setFeishu(result);
                            setManualSecret('');
                            void action('feishu:connect');
                          }
                        });
                      }}
                    >
                      <label>
                        App ID
                        <Input
                          value={manualAppId}
                          onChange={(event) => setManualAppId(event.target.value)}
                          autoComplete="off"
                          placeholder="cli_…"
                          required
                        />
                      </label>
                      <label>
                        App Secret
                        <Input
                          type="password"
                          value={manualSecret}
                          onChange={(event) => setManualSecret(event.target.value)}
                          autoComplete="new-password"
                          required
                        />
                      </label>
                      <ActionButton className="secondary-button" type="submit">
                        保存并连接
                      </ActionButton>
                    </form>
                  </details>
                )}
            </Tabs.Panel>
          )}
          {settingsTab === 'learning' && (
            <Tabs.Panel id="learning">
              <LearningPanel
                state={learning}
                onChange={setLearning}
                invoke={action}
                onExported={() => showToast('文档已导出')}
              />
            </Tabs.Panel>
          )}
        </div>
      </Tabs>
    </section>
  ) : null;

  if (!loaded)
    return (
      <div className="onboarding-loading">
        {startupError ? (
          <div role="alert">
            <p>{startupError}</p>
            <Button variant="secondary" onPress={() => window.location.reload()}>
              重新打开工作区
            </Button>
          </div>
        ) : (
          <span role="status">正在打开工作区…</span>
        )}
      </div>
    );

  return (
    <>
      {workbenchMounted && (
        <div
          className="app-workbench"
          hidden={onboardingVisible && !onboardingTransition}
          data-onboarding-enter={onboardingTransition}
          inert={onboardingVisible}
          aria-hidden={onboardingVisible || undefined}
        >
          <Sidebar.Provider
            open={sidebarShown}
            onOpenChange={setSidebar}
            collapsible="offcanvas"
            toggleShortcut={false}
            className={`app-shell ${sidebarShown ? '' : 'sidebar-collapsed'} ${browserVisible ? '' : 'browser-collapsed'}`}
          >
            <Sidebar
              className="athena-sidebar"
              aria-label="主导航"
              aria-hidden={!sidebarShown}
              inert={!sidebarShown}
            >
              <div className="window-drag sidebar-top">
                <ActionButton
                  className="icon-button"
                  title="收起侧栏 · ⌘ B"
                  aria-label="收起侧栏"
                  onPress={() => setSidebar(false)}
                >
                  <Icon icon={PanelLeftCloseIcon} size={17} />
                </ActionButton>
              </div>
              <Sidebar.Header className="brand">
                <img className="brand-mark" src={athenaLogo} alt="" />
                <span>Athena</span>
              </Sidebar.Header>
              <ActionButton
                className="new-conversation"
                variant="secondary"
                onPress={() => void newConversation()}
              >
                {({ isHovered }) => (
                  <>
                    <TurnIcon kind="plus" size={17} hovered={isHovered} />
                    <span>新对话</span>
                    <kbd>⌘ N</kbd>
                  </>
                )}
              </ActionButton>
              <ActionButton className="search-conversation" onPress={() => setSearchOpen(true)}>
                <Icon icon={Search01Icon} size={17} />
                <span>搜索对话</span>
                <kbd>⌘ K</kbd>
              </ActionButton>
              <ActionButton
                className="workspace-selector"
                onPress={() => void workspace()}
                title={
                  settings.workspaceMode === 'personal' ? '选择项目文件夹' : settings.workspace
                }
              >
                <Icon icon={Folder01Icon} size={16} />
                <span>{workspaceLabel}</span>
                <Icon icon={ArrowDown01Icon} size={13} />
              </ActionButton>
              <div className="sidebar-section-row">
                <div className="sidebar-section-label">{showArchived ? '已归档' : '对话'}</div>
                {archivedConversations.length > 0 && (
                  <ActionButton
                    className="archived-toggle"
                    onPress={() => setShowArchived((value) => !value)}
                  >
                    <Icon icon={showArchived ? ArrowLeft01Icon : Archive01Icon} size={14} />
                    <span>{showArchived ? '返回对话列表' : '已归档'}</span>
                  </ActionButton>
                )}
              </div>
              <Sidebar.Content
                className="conversation-list"
                aria-label={showArchived ? '已归档的对话' : '对话列表'}
              >
                {sidebarConversations.length ? (
                  sidebarConversations.map((item) => {
                    const current = item.id === conversationId && !showUsage && !settingsTab;
                    const running = item.messages.some((message) => message.status === 'streaming');
                    const echo = conversationEcho(item);
                    return (
                      <div
                        key={rowKey(item)}
                        className={`conversation-row ${current ? 'is-current' : ''}`}
                        data-conversation={rowKey(item)}
                      >
                        <ActionButton
                          className={`conversation-link ${current ? 'active' : ''}`}
                          aria-current={current ? 'page' : undefined}
                          onPress={() => selectConversation(item.id)}
                          title={item.title}
                        >
                          {echo && <PhaseGlyph kind={echo.glyph} still={echo.still} />}
                          <span>{item.title}</span>
                          {echo && <em>{echo.label}</em>}
                        </ActionButton>
                        {item.id && (
                          <ConversationMenu
                            title={item.title}
                            archived={isArchived(item)}
                            running={running}
                            onArchive={() => void setArchived(item, !isArchived(item))}
                            onDelete={() => setDeleteTarget(item)}
                          />
                        )}
                      </div>
                    );
                  })
                ) : (
                  <p className="sidebar-empty">新的对话会保存在这里</p>
                )}
              </Sidebar.Content>
              <Sidebar.Footer className="sidebar-bottom">
                <ActionButton
                  className={`sidebar-usage ${showUsage ? 'active' : ''}`}
                  aria-current={showUsage ? 'page' : undefined}
                  onPress={openUsage}
                >
                  <Icon icon={ChartNoAxesCombinedIcon} size={16} />
                  <span>用量</span>
                </ActionButton>
                <ActionButton
                  className={`sidebar-settings ${settingsTab ? 'active' : ''}`}
                  onPress={() => openSettings('agent')}
                >
                  <Icon icon={Settings02Icon} size={16} />
                  <span>设置</span>
                </ActionButton>
                <UserMenu
                  name={localUserName}
                  appearance={appearance}
                  onAppearanceChange={setAppearance}
                  onSettings={() => openSettings('agent')}
                  onUsage={openUsage}
                  onWorkspace={() => void workspace()}
                />
              </Sidebar.Footer>
            </Sidebar>
            <main
              ref={panels}
              className={`workspace-panels ${resizingBrowser ? 'is-resizing' : ''}`}
              data-live-layout={fullBrowser ? 'browser' : voiceMode}
              style={{ '--browser-drawer-width': fullBrowser ? '100%' : `${drawerWidth}px` } as React.CSSProperties}
            >
              {sandboxPips
                .filter((pip) => pip.conversationId === conversation?.id)
                .map((sandboxPip, index) => (
                  <SandboxPip
                    key={`${sandboxPip.conversationId}:${sandboxPip.target}`}
                    index={index}
                    front={frontPip === `${sandboxPip.conversationId}:${sandboxPip.target}`}
                    state={sandboxPip}
                    onClose={() =>
                      void action('sandbox:pip/close', {
                        conversationId: sandboxPip.conversationId,
                        target: sandboxPip.target,
                      })
                    }
                    onExpand={() => selectConversation(sandboxPip.conversationId)}
                    onConnect={() =>
                      void action('sandbox:connect', {
                        conversationId: sandboxPip.conversationId,
                        target: sandboxPip.target,
                      })
                    }
                    onOpenPreview={() => {
                      setBrowserVisible(true);
                      void action('sandbox:preview/open', {
                        conversationId: sandboxPip.conversationId,
                        target: sandboxPip.target,
                      });
                    }}
                  />
                ))}
              <div className="work-area" hidden={fullBrowser} inert={fullBrowser}>
                <header className="topbar window-drag">
                  <div className={`topbar-title ${sidebar ? '' : 'with-traffic-lights'}`}>
                    {!sidebar && (
                      <ActionButton
                        className="icon-button"
                        aria-label="展开侧栏"
                        onPress={() => setSidebar(true)}
                      >
                        <Icon icon={PanelLeftOpenIcon} size={17} />
                      </ActionButton>
                    )}
                    <span className="t-title" data-enter={viewEnter}>
                      {settingsTab ? '设置' : showUsage ? '用量' : conversation?.title || '新对话'}
                    </span>
                  </div>
                  <div className="topbar-actions">
                    {settingsTab ? (
                      <ActionButton className="text-button" onPress={() => setSettingsTab(null)}>
                        返回对话
                      </ActionButton>
                    ) : (
                      <>
                        {!isHome && (
                          <ActionButton
                            className="connection-button local-agent-status"
                            onPress={() => openSettings('agent')}
                            title={
                              currentConnection?.status === 'error'
                                ? currentConnection.message
                                : undefined
                            }
                          >
                            <AgentIcon agent={currentAgentId} size={15} />
                            {currentConnection?.status === 'starting' ? (
                              <Icon icon={Loading02Icon} size={12} className="spin" />
                            ) : (
                              <span
                                className={`status-dot ${agentStatus === '已就绪' ? 'online' : ''}`}
                              />
                            )}
                            <span>{currentAgent?.name || '本机 Agent'}</span>
                            <span className="agent-status-caption">
                              {permissions?.mode === 'bypass' && hostScope === 'tools' ? 'Bypass' : agentStatus}
                            </span>
                          </ActionButton>
                        )}
                        {sandboxEnabled && (
                          <ActionButton
                            className="connection-button sandbox-pip-toggle"
                            aria-label="独立沙箱"
                            onPress={() =>
                              void action('sandbox:pip/open', {
                                conversationId: conversation?.id,
                              })
                            }
                          >
                            <Icon icon={CloudIcon} size={16} />
                            <span>独立沙箱</span>
                          </ActionButton>
                        )}
                        <ActionButton
                          variant="secondary"
                          className={`browser-toggle ${browserVisible ? 'is-on' : ''}`}
                          aria-label={browserVisible ? '收起浏览器' : '展开浏览器'}
                          onPress={() => {
                            setShowUsage(false);
                            setBrowserVisible((value) => !value);
                            if (browserVisible) focusComposer();
                          }}
                        >
                          <Icon icon={PanelRightOpenIcon} size={16} />
                          <span>{browserVisible ? '收起浏览器' : '打开浏览器'}</span>
                        </ActionButton>
                      </>
                    )}
                  </div>
                </header>
                {settingsWorkspace}
                {showUsage && !settingsTab && <UsagePanel enter={viewEnter} />}
                <div className="conversation-column" hidden={showUsage || Boolean(settingsTab)}>
                  <div
                    className={`chat-panel ${editingElement ? 'is-editing' : ''} ${isHome ? 'is-home' : ''}`}
                    style={isHome && voiceMode === 'chat' && homeVoiceTop.current !== undefined
                      ? { '--live-home-input-top': `${homeVoiceTop.current}%` } as React.CSSProperties
                      : undefined}
                  >
                    {/* Tabs renders its children a second time to collect its tabs. The composer
                        stays outside it, so its Skill menu is not collected as well. */}
                    <Tabs
                      variant="primary"
                      selectedKey={editingElement ? 'element' : 'conversation'}
                      onSelectionChange={(key) => {
                        setInspectorOpen(key === 'element');
                        if (key === 'element') setBrowserVisible(true);
                      }}
                      className="chat-tabs"
                      aria-label="AI 工作区"
                    >
                      <Tabs.ListContainer className="workspace-view-tabs">
                        <Tabs.List aria-label="工作区视图">
                          <Tabs.Tab id="conversation">
                            <Icon icon={MessageSquareIcon} size={14} />
                            对话
                            <Tabs.Indicator />
                          </Tabs.Tab>
                          <Tabs.Tab id="element" isDisabled={browser.status !== 'ready'}>
                            <Icon icon={Settings02Icon} size={14} />
                            元素
                            <Tabs.Indicator />
                          </Tabs.Tab>
                        </Tabs.List>
                      </Tabs.ListContainer>
                      <Tabs.Panel
                        id="conversation"
                        shouldForceMount
                        hidden={editingElement}
                        className="chat-scroll"
                        ref={scroll}
                        onScroll={() => {
                          const node = scroll.current;
                          if (node)
                            stickToBottom.current =
                              node.scrollHeight - node.scrollTop - node.clientHeight < 120;
                        }}
                      >
                        {!messages.length ? (
                          <div className="welcome t-page-rise" data-enter={viewEnter} hidden={voiceVisible}>
                            <img className="welcome-symbol" src={athenaLogo} alt="Athena" />
                            <h1>今天想完成什么？</h1>
                            <p>打开网页、调整界面，或把任务交给 Athena。</p>
                          </div>
                        ) : (
                          <div className="messages t-page-rise" data-enter={viewEnter}>
                            {messages.map((message) => (
                              <article
                                key={message.id}
                                className={`message ${message.role} ${message.status === 'error' ? 'message-error' : ''}`}
                              >
                                {message.role === 'user' ? (
                                  <ProChatMessage.User>
                                    {message.images?.length ? (
                                      <ImageAttachments images={message.images} />
                                    ) : null}
                                    {Boolean(message.files?.length) && (
                                      <WorkspaceFileAttachments files={message.files!} />
                                    )}
                                    {(message.displayText ?? message.text) && (
                                      <div className="user-message-row">
                                        {message.text && (
                                          <ChatMessageActions>
                                            <Tooltip delay={500}>
                                              <ChatMessageActions.Copy
                                                aria-label="复制消息"
                                                isCopied={toast?.copiedMessageId === message.id}
                                                onPress={() => copyMessage(message)}
                                              />
                                              <Tooltip.Content>复制消息</Tooltip.Content>
                                            </Tooltip>
                                          </ChatMessageActions>
                                        )}
                                        {(message.displayText ?? message.text) && (
                                          <ProChatMessage.Bubble className="user-message-text">
                                            <MentionText
                                              text={message.displayText ?? message.text}
                                              mentions={message.mentions}
                                            />
                                          </ProChatMessage.Bubble>
                                        )}
                                      </div>
                                    )}
                                    {message.source === 'feishu' && (
                                      <div className="message-source">
                                        <Icon icon={Link02Icon} size={11} />
                                        来自飞书
                                      </div>
                                    )}
                                    {message.context &&
                                      !message.files?.length &&
                                      !message.mentions?.length &&
                                      message.source !== 'feishu' && (
                                        <div className="message-context">
                                          <Icon icon={Cursor01Icon} size={11} />
                                          已附加页面上下文
                                        </div>
                                      )}
                                  </ProChatMessage.User>
                                ) : (
                                  <ProChatMessage.Assistant>
                                    <ProChatMessage.Body>
                                      <AssistantTurn
                                        heading={
                                          <div className="assistant-label">
                                            <ProChatMessage.Avatar src={athenaLogo} alt="" />
                                            <span>Athena</span>
                                          </div>
                                        }
                                        message={message}
                                        conversationId={conversationId!}
                                        agent={currentAgentId}
                                        requests={conversationRequests.filter(
                                          (pending) => pending.messageId === message.id && !(liveTyping && pending === loginRequest),
                                        )}
                                        last={message === messages.at(-1)}
                                        readOnly={archived}
                                        busy={busy}
                                        onAction={action}
                                        onShowBrowser={() => setBrowserVisible(true)}
                                        historyAction={
                                          message.status !== 'streaming' &&
                                          message.webSessionId && (
                                            <ProChatMessage.Action
                                              isIconOnly={false}
                                              onPress={() => {
                                                setNativeRecordId(message.webSessionId);
                                                setBrowserVisible(true);
                                              }}
                                            >
                                              查看网页执行过程
                                            </ProChatMessage.Action>
                                          )
                                        }
                                        actions={
                                          message.status !== 'streaming' &&
                                          copyableText(message, message === messages.at(-1)) && (
                                            <ChatMessageActions>
                                              <Tooltip delay={500}>
                                                <ChatMessageActions.Copy
                                                  aria-label="复制回答"
                                                  isCopied={toast?.copiedMessageId === message.id}
                                                  onPress={() => copyMessage(message)}
                                                />
                                                <Tooltip.Content>复制回答</Tooltip.Content>
                                              </Tooltip>
                                            </ChatMessageActions>
                                          )
                                        }
                                      >
                                        {replyText(message) && (
                                          <ProChatMessage.Content className="markdown">
                                            <ReplyMarkdown
                                              text={replyText(message)}
                                              onOpenLink={openConversationLink}
                                            />
                                          </ProChatMessage.Content>
                                        )}
                                      </AssistantTurn>
                                    </ProChatMessage.Body>
                                  </ProChatMessage.Assistant>
                                )}
                              </article>
                            ))}
                          </div>
                        )}
                      </Tabs.Panel>
                      <Tabs.Panel
                        id="element"
                        shouldForceMount
                        className="element-workspace"
                        hidden={!editingElement}
                      >
                        <ElementInspector
                          hidden={!editingElement}
                          selected={browser.selectedElement}
                          tabId={browser.activeTabId}
                          previews={browser.previewEdits ?? []}
                          controlSurface={browser.elementControls}
                          onAction={action}
                          onClose={() => {
                            setInspectorOpen(false);
                            focusComposer();
                          }}
                          onSourceRequest={requestSource}
                        />
                      </Tabs.Panel>
                    </Tabs>
                    <div className="composer-area" hidden={voiceVisible && voiceMode !== 'chat'}>
                      {archived && conversation && (
                        <div className="archived-notice">
                          <Icon icon={Archive01Icon} size={16} />
                          <span>这段对话已归档，恢复后可以继续。</span>
                          <ActionButton
                            variant="secondary"
                            onPress={() => void setArchived(conversation, false)}
                          >
                            恢复对话
                          </ActionButton>
                        </div>
                      )}
                      {/* What the open page offers, known from the moment it loaded. */}
                      {pageOffers.length > 0 && (
                        <div className="page-hints" role="group" aria-label="这个页面可以做的事">
                          <span className="page-hints-lead">
                            <Icon icon={EarthIcon} size={13} />
                            已读完这一页
                          </span>
                          {pageOffers.map((hint) => (
                            <ActionButton
                              key={hint.id}
                              className="page-hint"
                              title={hint.detail}
                              onPress={() => {
                                setDraft(hint.prompt);
                                focusComposer();
                              }}
                            >
                              {hint.label}
                            </ActionButton>
                          ))}
                        </div>
                      )}
                      <motion.div className="composer-surface"
                        hidden={archived}
                        layout={!reduceVoiceMotion}
                        initial={false}
                        style={{ borderRadius: 24 }}
                        transition={{ layout: { duration: reduceVoiceMotion ? 0 : 0.28, ease: [0.22, 1, 0.36, 1] } }}
                        data-input-mode={voiceMode === 'chat' ? 'voice' : 'text'}
                      >
                        <motion.div className="composer-text-layer"
                          data-active={voiceMode !== 'chat'}
                          aria-hidden={voiceMode === 'chat' || undefined}
                          inert={voiceMode === 'chat'}
                          initial={false}
                          animate={{ opacity: voiceMode === 'chat' ? 0 : 1, y: voiceMode === 'chat' ? -5 : 0 }}
                          transition={{ duration: reduceVoiceMotion ? 0 : 0.18, ease: 'easeOut' }}
                        >
                      <PromptInput
                        ref={composer}
                        hidden={archived}
                        className={`composer ${busy ? 'is-busy' : ''}`}
                        status={busy ? 'streaming' : 'ready'}
                        lockInputOnRun={false}
                        allowSubmitWhileRunning={queueable}
                        maxHeight={160}
                        onSubmit={() => {
                          if (fileMenuOpen) {
                            const first = fileOptions.find((item) => !files.includes(item));
                            if (first) addFiles([first], true);
                            return;
                          }
                          // Skills can arrive after the slash was typed, so the menu shows with
                          // nothing highlighted. Enter then takes its first Skill, not the query.
                          const first = skillMenuVisible
                            ? skillOptions.find((skill) => !skillUnavailable(skill.name))
                            : undefined;
                          if (skillMenuVisible && commandOptions[0])
                            void executeCommand(commandOptions[0]);
                          else if (first) insertSkill(first);
                          else void send();
                        }}
                        onStop={() => void action('conversation:stop')}
                        onPasteCapture={pasteImages}
                        onDragOver={(event) => {
                          if (event.dataTransfer.types.includes('Files')) event.preventDefault();
                        }}
                        onDrop={async (event) => {
                          if (!event.dataTransfer.types.includes('Files')) return;
                          event.preventDefault();
                          const dropped = Array.from(event.dataTransfer.files);
                          const workspaceFiles = dropped.filter(
                            (file) => !file.type.startsWith('image/'),
                          );
                          try {
                            if (workspaceFiles.length) {
                              const selected = await window.workbench.droppedWorkspaceFiles(
                                settings.workspace,
                                workspaceFiles,
                              );
                              if (viewedConversation.current.draftKey !== draftKey) return;
                              addFiles(selected);
                            }
                            addImages(dropped.filter((file) => file.type.startsWith('image/')));
                          } catch (error) {
                            showToast(errorText(error), true);
                          }
                        }}
                      >
                        <input
                          type="file"
                          hidden
                          ref={imagePicker}
                          accept={IMAGE_TYPES.join(',')}
                          multiple
                          aria-label="选择要添加的图片"
                          onChange={(event) => {
                            if (pickerDraftKey.current === draftKey)
                              addImages(Array.from(event.target.files || []));
                            event.target.value = '';
                            focusComposer();
                          }}
                        />
                        <MessageQueue
                          items={queued}
                          paused={Boolean(conversationId && queue.paused.includes(conversationId))}
                          onEdit={(item) => void editQueued(item)}
                          onRemove={(item) => void action('queue:remove', { id: item.id })}
                          onResume={() => void action('queue:resume', { conversationId })}
                        />
                        <PromptInput.Shell>
                          {/* Only the field and its Skill menu sit in Tokens: a toolbar menu
                              inside it would join the suggestions. */}
                          <PromptInput.Tokens>
                            <PromptInput.Content>
                              {(images.length > 0 || files.length > 0) && (
                                <PromptInput.Attachments>
                                  {images.length > 0 && (
                                    <ImageAttachments images={images} onRemove={removeImage} />
                                  )}
                                  {files.length > 0 && (
                                    <WorkspaceFileAttachments files={files} onRemove={removeFile} />
                                  )}
                                </PromptInput.Attachments>
                              )}
                              {images.length > 0 &&
                                (images.some((image) => image.error) ||
                                  !supportsImages(currentAgentId)) && (
                                  <p
                                    id="composer-image-error"
                                    className="composer-image-error"
                                    role="alert"
                                  >
                                    {images.find((image) => image.error)?.error ||
                                      '当前运行时不支持图片，请更换运行时或移除图片。'}
                                  </p>
                                )}

                              <PromptInput.TokenInput
                                tokens={tokens}
                                aria-describedby={
                                  images.some((image) => image.error) ||
                                  (images.length && !supportsImages(currentAgentId))
                                    ? 'composer-image-error'
                                    : undefined
                                }
                                aria-label="发送给 Agent 的任务"
                                placeholder={
                                  mentions.length
                                    ? '想对这些元素做什么？'
                                    : '描述任务，@ 引用文件，/ 选择命令…'
                                }
                              >
                                {(segment) => {
                                  const value = segment.value;
                                  if (isSkillToken(value))
                                    return (
                                      <PromptInput.Token className="composer-skill-reference">
                                        <Icon icon={AiBookIcon} size={14} />
                                        <span
                                          title={
                                            value.source === 'local'
                                              ? '本机 Skill'
                                              : `${currentAgent?.name ?? currentAgentId} Skill`
                                          }
                                        >
                                          {segment.text}
                                        </span>
                                      </PromptInput.Token>
                                    );
                                  return (
                                    <PromptInput.Token className="element-token">
                                      <span
                                        className="element-token-body"
                                        title={
                                          value
                                            ? `${value.tag}${value.role ? ` · ${value.role}` : ''} · ${value.name}`
                                            : undefined
                                        }
                                      >
                                        <Icon icon={Cursor01Icon} size={11} aria-hidden />
                                        <span className="element-reference-label">
                                          {value?.name ?? segment.text}
                                        </span>
                                        <small>{segment.text.slice(1, -1)}</small>
                                      </span>
                                    </PromptInput.Token>
                                  );
                                }}
                              </PromptInput.TokenInput>
                            </PromptInput.Content>
                            <PromptInput.TokenSuggestions
                              tokens={tokens}
                              isOpen={skillMenuVisible || fileMenuOpen}
                              placement="top start"
                              className="skill-slash-menu"
                              maxHeight={320}
                            >
                              <Menu aria-label={fileMenuOpen ? '工作区文件' : '命令与 Skills'}>
                                {fileMenuOpen && !fileOptions.length && (
                                  <Menu.Item id="file-empty" isDisabled textValue="工作区文件">
                                    <Label>
                                      {fileResults?.key !== fileQueryKey
                                        ? '正在查找…'
                                        : fileResults.error || '没有匹配的文件'}
                                    </Label>
                                  </Menu.Item>
                                )}
                                {fileMenuOpen &&
                                  fileOptions.map((file) => (
                                    <Menu.Item
                                      key={'file:' + file}
                                      id={'file:' + file}
                                      textValue={file}
                                      isDisabled={files.includes(file)}
                                      onAction={() => addFiles([file], true)}
                                    >
                                      <Icon icon={FolderOpenIcon} size={16} />
                                      <div className="skill-option-copy">
                                        <Label>{file.split('/').at(-1)}</Label>
                                        <Description>{file}</Description>
                                      </div>
                                    </Menu.Item>
                                  ))}
                                {commandOptions.length > 0 && (
                                  <Menu.Section aria-label="Athena 命令">
                                    <Header>命令</Header>
                                    {commandOptions.map((command) => (
                                      <Menu.Item
                                        key={`command:${command.name}`}
                                        id={`command:${command.name}`}
                                        textValue={command.name}
                                        onAction={() => void executeCommand(command)}
                                      >
                                        <Icon icon={commandIcons[command.icon]} size={16} />
                                        <div className="skill-option-copy">
                                          <Label>
                                            /{command.name}
                                            <span className="integration-source">
                                              {command.label}
                                            </span>
                                          </Label>
                                          <Description>{command.description}</Description>
                                        </div>
                                      </Menu.Item>
                                    ))}
                                  </Menu.Section>
                                )}
                                {skillMenuOpen && skillOptions.length > 0 && (
                                  <Menu.Section aria-label="可用 Skills">
                                    <Header>Skills</Header>
                                    {skillOptions.map((skill) => (
                                      <Menu.Item
                                        key={skill.key}
                                        id={skill.key}
                                        textValue={skill.name}
                                        isDisabled={skillUnavailable(skill.name)}
                                        onAction={() => insertSkill(skill)}
                                      >
                                        <Icon icon={AiBookIcon} size={16} />
                                        <div className="skill-option-copy">
                                          <Label>
                                            {skillReference(skill, skillTrigger).text}
                                            <span className="integration-source">
                                              {skill.source === 'provider'
                                                ? 'CLI Skill'
                                                : '本机 Skill'}
                                            </span>
                                          </Label>
                                          <Description>{skill.description}</Description>
                                        </div>
                                      </Menu.Item>
                                    ))}
                                  </Menu.Section>
                                )}
                              </Menu>
                            </PromptInput.TokenSuggestions>
                          </PromptInput.Tokens>
                          <PromptInput.Toolbar className="composer-controls">
                            <PromptInput.ToolbarStart>
                              <WebContextMenu
                                ready={
                                  browser.status === 'ready' && supportsBrowser(currentAgentId)
                                }
                                recording={browser.recording}
                                onPage={showCurrentPage}
                                onSelect={selectPageElement}
                                onRecord={recordPage}
                                onFiles={() =>
                                  void action<string[]>('workspace:pick-files', {
                                    workspace: settings.workspace,
                                  }).then((paths) => {
                                    if (paths) addFiles(paths);
                                  })
                                }
                                onImages={() => {
                                  pickerDraftKey.current = draftKey;
                                  imagePicker.current?.click();
                                }}
                                onSkills={() => {
                                  const at = field.caretPosition;
                                  const segment = field.segments[at.index];
                                  const prefix =
                                    segment?.type === 'text' &&
                                    at.offset > 0 &&
                                    !/\s/.test(segment.text[at.offset - 1])
                                      ? ' $'
                                      : '$';
                                  const next = field.replaceRangeWithSegments(
                                    at,
                                    at,
                                    [{ type: 'text', text: prefix }],
                                    true,
                                  );
                                  requestAnimationFrame(() => {
                                    if (viewedConversation.current.draftKey !== draftKey) return;
                                    focusComposer();
                                    storeField(
                                      next.withCaretPosition({
                                        index: at.index,
                                        offset: at.offset + prefix.length,
                                      }),
                                    );
                                  });
                                }}
                                imagesEnabled={supportsImages(currentAgentId)}
                              />
                              <Dropdown isOpen={agentMenu} onOpenChange={setAgentMenu}>
                                <ActionButton
                                  className="agent-picker"
                                  variant="ghost"
                                  size="md"
                                  aria-label="选择 Agent"
                                  aria-describedby="composer-agent-name"
                                  title={currentAgent?.name || currentAgentId}
                                >
                                  <AgentIcon agent={currentAgentId} size={18} />
                                  <span id="composer-agent-name" className="sr-only">
                                    {currentAgent?.name || currentAgentId}
                                  </span>
                                  <Icon
                                    icon={ArrowDown01Icon}
                                    className="picker-chevron"
                                    aria-hidden
                                    size={12}
                                  />
                                </ActionButton>
                                <Dropdown.Popover placement="top start" className="agent-menu">
                                  <Dropdown.Menu
                                    aria-label="本机 Agent"
                                    onAction={(key) => {
                                      if (key === 'manage') {
                                        setAgentMenu(false);
                                        openSettings('agent');
                                      } else if (key === 'native') {
                                        void action('runtime:open-native', { conversationId });
                                      } else void selectAgent(key as Settings['agent']);
                                    }}
                                  >
                                    <Dropdown.Section>
                                      {agents.map((agent) => (
                                        <Dropdown.Item
                                          key={agent.id}
                                          id={agent.id}
                                          textValue={agent.name}
                                          isDisabled={
                                            !agent.available ||
                                            !agent.supported ||
                                            busy ||
                                            switchingAgent
                                          }
                                        >
                                          <AgentIcon agent={agent.id} size={22} />
                                          <div className="agent-option-copy">
                                            <Label>{agent.name}</Label>
                                            <Description>
                                              {agent.available
                                                ? agent.supported
                                                  ? agent.version || '已安装'
                                                  : '已检测，暂未接入'
                                                : '未检测到'}
                                            </Description>
                                          </div>
                                          {agent.id === currentAgentId && (
                                            <Icon
                                              icon={Tick02Icon}
                                              size={14}
                                              className="agent-selected"
                                            />
                                          )}
                                        </Dropdown.Item>
                                      ))}
                                    </Dropdown.Section>
                                    <Dropdown.Item
                                      id="native"
                                      textValue="打开原生会话"
                                      isDisabled={!currentAgent?.available}
                                    >
                                      <Icon icon={TerminalIcon} size={15} />
                                      <Label>打开原生会话</Label>
                                    </Dropdown.Item>
                                    <Dropdown.Item id="manage" textValue="管理本机 Agent">
                                      <Icon icon={Settings02Icon} size={15} />
                                      <Label>管理本机 Agent</Label>
                                    </Dropdown.Item>
                                  </Dropdown.Menu>
                                </Dropdown.Popover>
                              </Dropdown>
                              <ModelPicker
                                settings={conversationSettings}
                                openRequest={modelMenuRequest}
                                conversationId={conversationId}
                                busy={busy}
                                connectionReady={currentConnection?.status === 'ready'}
                                onChange={setSettings}
                              />
                            </PromptInput.ToolbarStart>
                            <PromptInput.ToolbarEnd className="composer-right">
                              {currentAgentId === 'codex' && !conversation?.recordingId && (
                                <ActionButton data-live-text-entry="" size="md" variant="secondary" aria-label="Live 打字"
                                  title="全屏浏览网页，用文字与 Athena 协作"
                                  isDisabled={archived || setupRequired || (busy && !loginRequest) || !currentAgent?.available}
                                  onPress={() => void enterLive(true)}>
                                  <Icon icon={KeyboardIcon} size={16} />Live 打字
                                </ActionButton>
                              )}
                              <ActionButton isIconOnly size="md" variant="ghost" className="live-entry" data-live-entry=""
                                aria-label="语音通话" title="Live 语音通话" isDisabled={archived || setupRequired}
                                onPress={() => void enterLive()}>
                                <Icon icon={Mic01Icon} size={17} />
                              </ActionButton>
                              {currentPhase?.kind === 'waiting' ? (
                                <span className="composer-hint is-waiting">
                                  <PhaseGlyph kind="wait" still />
                                  Athena 在等你处理上面的请求
                                </span>
                              ) : (
                                <span className="composer-hint">
                                  {!busy
                                    ? '↵ 发送'
                                    : queueable || currentBusy
                                      ? '↵ 加入队列'
                                      : '另一任务进行中'}
                                </span>
                              )}
                              {queueable && (
                                <ActionButton
                                  className="composer-stop"
                                  aria-label="停止任务"
                                  isIconOnly
                                  size="md"
                                  variant="secondary"
                                  onPress={() => void action('conversation:stop')}
                                >
                                  <Icon icon={StopIcon} size={16} />
                                </ActionButton>
                              )}
                              {/* With something to send, the button queues it; the library
                                  shows its stop button only while the field is empty. */}
                              <PromptInput.Send
                                aria-label={queueable ? '加入队列' : busy ? '停止任务' : '发送任务'}
                                isDisabled={busy ? (queueable ? false : undefined) : !sendable}
                              />
                            </PromptInput.ToolbarEnd>
                          </PromptInput.Toolbar>
                        </PromptInput.Shell>
                      </PromptInput>
                        </motion.div>
                        <motion.div ref={setComposerVoiceAnchor} className="live-composer-anchor"
                          data-active={voiceMode === 'chat'}
                          aria-hidden={voiceMode !== 'chat' || undefined}
                          inert={voiceMode !== 'chat'}
                          initial={false}
                          animate={{ opacity: voiceMode === 'chat' ? 1 : 0, y: voiceMode === 'chat' ? 0 : 5 }}
                          transition={{ duration: reduceVoiceMotion ? 0 : 0.18, ease: 'easeOut', delay: voiceMode === 'chat' && !reduceVoiceMotion ? 0.04 : 0 }}
                        />
                      </motion.div>
                      <div hidden={voiceVisible}>
                      {archived ? null : !loaded ? (
                        <p className="composer-availability" role="status">
                          <Icon icon={Loading02Icon} size={14} className="spin" />
                          正在读取本机配置…
                        </p>
                      ) : setupRequired ? (
                        <div className="composer-availability" role="status">
                          <span>准备好连接和工作目录，就可以开始任务。</span>
                          <ActionButton
                            className="text-button"
                            isDisabled={openingOnboarding}
                            onPress={() => void openOnboarding()}
                          >
                            继续准备
                          </ActionButton>
                        </div>
                      ) : (
                        !currentAgent?.available && (
                          <div className="composer-availability" role="status">
                            <span>当前 Agent 尚不可用。</span>
                            <ActionButton
                              className="text-button"
                              onPress={() => openSettings('agent')}
                            >
                              管理 Agent
                            </ActionButton>
                          </div>
                        )
                      )}
                      {!archived &&
                        loaded &&
                        currentAgent?.available &&
                        currentConnection?.status === 'error' && (
                          <div className="composer-availability" role="alert">
                            <span>
                              {currentConnection.message ||
                                '本机 Agent 连接失败，请检查连接后重试。'}
                            </span>
                            <ActionButton
                              className="text-button"
                              onPress={() => openSettings('agent')}
                            >
                              检查连接
                            </ActionButton>
                          </div>
                        )}
                      {isHome && !voiceVisible && !archived && (
                        <PromptSuggestion className="mt-7">
                          <PromptSuggestion.Items className="welcome-suggestions">
                            <PromptSuggestion.Item onPress={showCurrentPage}>
                              <span>
                                查看当前页面
                                <PromptSuggestion.ItemMeta className="block">
                                  理解页面内容与结构
                                </PromptSuggestion.ItemMeta>
                              </span>
                            </PromptSuggestion.Item>
                            <PromptSuggestion.Item
                              isDisabled={browser.status !== 'ready'}
                              onPress={selectPageElement}
                            >
                              <span>
                                选取并修改元素
                                <PromptSuggestion.ItemMeta className="block">
                                  在网页中直接预览调整
                                </PromptSuggestion.ItemMeta>
                              </span>
                            </PromptSuggestion.Item>
                            <PromptSuggestion.Item
                              isDisabled={browser.status !== 'ready' || browser.recording}
                              onPress={recordPage}
                            >
                              <span>
                                录制一段操作
                                <PromptSuggestion.ItemMeta className="block">
                                  保存步骤，交给 Agent 分析
                                </PromptSuggestion.ItemMeta>
                              </span>
                            </PromptSuggestion.Item>
                          </PromptSuggestion.Items>
                        </PromptSuggestion>
                      )}
                      </div>
                    </div>
                    <div className="composer-footer" hidden={voiceVisible && voiceMode !== 'chat'}>
                      <Icon icon={Folder01Icon} size={14} />
                      <ActionButton
                        onPress={() => void workspace()}
                        title={
                          settings.workspaceMode === 'personal'
                            ? '选择项目文件夹'
                            : settings.workspace
                        }
                      >
                        {workspaceLabel}
                      </ActionButton>
                      <span>· 本机工作区</span>
                      {browser.recording && (
                        <span className="composer-recording">
                          <span className="record-dot" />
                          录制中
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              <aside
                hidden={showUsage || Boolean(settingsTab)}
                className={`browser-drawer ${browserVisible ? 'is-open' : ''}`}
                aria-label="浏览器侧栏"
                aria-hidden={!browserVisible}
                inert={!browserVisible}
              >
                <div
                  className="browser-resizer"
                  role="separator"
                  aria-label="调整浏览器宽度"
                  aria-orientation="vertical"
                  aria-valuemin={minDrawerWidth}
                  aria-valuemax={maxDrawerWidth}
                  aria-valuenow={drawerWidth}
                  tabIndex={browserVisible ? 0 : -1}
                  onPointerDown={(event) => {
                    resizeStart.current = { x: event.clientX, width: drawerWidth };
                    setResizingBrowser(true);
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    if (resizeStart.current)
                      setBrowserWidth(
                        clampDrawerWidth(
                          resizeStart.current.width + resizeStart.current.x - event.clientX,
                        ),
                      );
                  }}
                  onPointerUp={(event) => {
                    resizeStart.current = undefined;
                    setResizingBrowser(false);
                    event.currentTarget.releasePointerCapture(event.pointerId);
                  }}
                  onPointerCancel={() => {
                    resizeStart.current = undefined;
                    setResizingBrowser(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                      event.preventDefault();
                      setBrowserWidth(
                        clampDrawerWidth(drawerWidth + (event.key === 'ArrowLeft' ? 30 : -30)),
                      );
                    }
                  }}
                />
                <BrowserPane
                  onDraft={(text) => {
                    setDraft(text);
                    focusComposer();
                  }}
                  immersiveVoice={fullBrowser}
                  voiceMirror={voiceMode === 'browser'}
                  voiceAnchor={setBrowserVoiceAnchor}
                  onVoicePage={setVoicePage}
                  state={browser}
                  web={web}
                  nativeRecordId={nativeRecordId}
                  taskBusy={busy}
                  recordings={recordings}
                  liveSteps={liveSteps}
                  initialFrame={lastFrame.current}
                  agentStatus={
                    runningPhase && {
                      text: phaseText(runningPhase.phase, runningPhase.agent),
                      glyph: phaseGlyph(runningPhase.phase, runningPhase.agent),
                    }
                  }
                  onAction={action}
                  onOpenSettings={() => openSettings('browser')}
                  onAnalyze={(id) => void analyze(id)}
                  onClose={() => {
                    setBrowserVisible(false);
                    focusComposer();
                  }}
                  inspectorOpen={editingElement}
                  onToggleInspector={() => setInspectorOpen((value) => !value)}
                />
              </aside>
              {liveTyping && browserVoiceAnchor && createPortal(
                <LiveTextBar
                  key={conversationId}
                  messages={messages}
                  draft={liveDraft}
                  ready={Boolean(voicePage)}
                  busy={busy}
                  phase={currentBusy && currentPhase ? {
                    text: phaseText(currentPhase, currentAgentId),
                    glyph: phaseGlyph(currentPhase, currentAgentId),
                  } : undefined}
                  handoff={loginRequest?.kind === 'approval' ? loginRequest.request : undefined}
                  onCheck={() => loginRequest && void action('agent:approval', {
                    id: loginRequest.request.id, conversationId, messageId: loginRequest.messageId,
                    approved: true,
                  })}
                  onFill={async (account, password) => {
                    if (!loginRequest || loginRequest.kind !== 'approval' || sending.current) return false;
                    sending.current = true;
                    try {
                      return await action<boolean>('agent:login-reply', {
                        id: loginRequest.request.id, conversationId, messageId: loginRequest.messageId,
                        origin: loginRequest.request.loginForm?.origin, tabId: browser.activeTabId,
                        account, password,
                      });
                    } finally {
                      sending.current = false;
                    }
                  }}
                  renderReply={text => <ReplyMarkdown text={text} onOpenLink={openConversationLink} />}
                  onDraft={value => setLiveDrafts(previous => ({ ...previous, [draftKey]: value }))}
                  onSend={() => void sendLiveText()}
                  onStop={() => void action('conversation:stop', { conversationId, messageId: messages.at(-1)?.id })}
                  onExit={leaveLiveText}
                />, browserVoiceAnchor)}
              {voiceMode && conversationId && (
                <div className="live-session-slot" data-mode={voiceMode}>
                  <LiveVoiceSurface
                    key={conversationId}
                    conversationId={conversationId}
                    mode={voiceMode}
                    page={voiceMode === 'browser' ? voicePage : undefined}
                    composerOverlayRoot={composerVoiceAnchor}
                    browserOverlayRoot={browserVoiceAnchor}
                    awaitingInput={conversationRequests.length > 0}
                    taskRunning={currentBusy}
                    agentStatus={currentBusy && runningPhase && runningConversation?.id === conversationId
                      ? { text: phaseText(runningPhase.phase, runningPhase.agent), glyph: phaseGlyph(runningPhase.phase, runningPhase.agent) }
                      : null}
                    onCallActiveChange={setVoiceInCall}
                    onClose={leaveLive}
                    onSettings={() => openSettings('voice')}
                    onToggleBrowser={() => {
                      setBrowserVisible(value => !value);
                      setVoiceReview(false);
                    }}
                    onToggleWorkspace={() => {
                      if (voiceElsewhere) {
                        setSettingsTab(null);
                        setShowUsage(false);
                        setVoiceReview(false);
                      } else setVoiceReview(value => !value);
                      setInspectorOpen(false);
                    }}
                    onStopTask={() => {
                      const turn = messages.find(message => message.status === 'streaming' && message.role === 'assistant');
                      if (turn) void action('conversation:stop', { conversationId, messageId: turn.id });
                    }}
                  />
                </div>
              )}
            </main>
            <ConversationSearch
              open={searchOpen}
              loaded={loaded}
              workspace={settings.workspace}
              conversations={conversations}
              onOpenChange={setSearchOpen}
              onSelect={selectConversation}
              onNew={() => void newConversation()}
            />
            <Modal.Backdrop isOpen={commandHelp} onOpenChange={setCommandHelp}>
              <Modal.Container size="md">
                <Modal.Dialog>
                  <Modal.CloseTrigger aria-label="关闭命令帮助" />
                  <Modal.Header>
                    <Modal.Heading>命令与 Skills</Modal.Heading>
                  </Modal.Header>
                  <Modal.Body>
                    <div className="command-help-list">
                      {composerCommands.map((command) => (
                        <div key={command.name}>
                          <strong>
                            /{command.name} · {command.label}
                          </strong>
                          <p>{command.description}</p>
                        </div>
                      ))}
                    </div>
                    <p className="integration-notice">
                      输入 / 选择命令，$ 选择 Skill，@ 引用工作区文件。用 ↑↓ 选择，Enter 确认，Esc
                      关闭。Shift+Enter 换行。
                    </p>
                  </Modal.Body>
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
            {deleteTarget && (
              <DeleteConversationDialog
                title={deleteTarget.title}
                pending={deleting}
                onCancel={() => setDeleteTarget(undefined)}
                onConfirm={() => void confirmDelete()}
              />
            )}
          </Sidebar.Provider>
        </div>
      )}
      {onboardingVisible && onboardingState && (
        <Onboarding
          state={onboardingState}
          initial={initialOnboarding}
          hasDraft={Boolean(draft.trim() || images.length || files.length)}
          onState={acceptOnboardingState}
          onExit={exitOnboarding}
        />
      )}
      {createPortal(
        <div className="app-notifications" role="region" aria-label="应用提醒">
          {toast && <AppToast message={toast} onDismiss={dismissToast} />}
          {workbenchMounted && !onboardingVisible && !voiceVisible && (
            <WorkbenchNotices update={codexUpdate} onShowRelease={openLink} />
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
