import { fastPreviewModel } from './page-preview';
import type { AgentId } from '../shared/types';
import type { ModelOption, ModelSelection } from '../shared/usage';

/**
 * The model a spoken turn of the agent runs on. On a call every step is waited for in silence,
 * and on the model chosen for typed work a step took 13 to 26 s: Claude Code takes spoken turns
 * on Sonnet at low effort. A page of a business knowledge pack keeps the chosen model, since
 * that work is planned and built, not restyled.
 */
export function spokenTurnModel(options: {
  spoken: boolean;
  enabled: boolean;
  agent: AgentId;
  packPage: boolean;
  recording: boolean;
  /** Models the local Claude Code lists; empty before the list has been read. */
  models: ModelOption[];
}): ModelSelection | undefined {
  if (
    !options.spoken ||
    !options.enabled ||
    options.agent !== 'claude' ||
    options.packPage ||
    options.recording
  )
    return;
  return fastPreviewModel(options.models) ?? { model: 'sonnet', effort: 'low' };
}
