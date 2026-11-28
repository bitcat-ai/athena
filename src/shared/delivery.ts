/**
 * Where a conversation stands on the way from a change drawn on a page to code on a branch.
 * The order is the host's to keep, not the model's: shape on the page, requirements the person
 * confirms, a plan grounded in the knowledge pack and the real code, the build in the business
 * sandboxes, delivery as a branch and a merge request, and a check on the real page.
 */
export type DeliveryRole = 'frontend' | 'backend';
export type DeliveryStage = 'shape' | 'requirements' | 'plan' | 'build' | 'deliver' | 'verify';
export const deliveryStages: Array<{ id: DeliveryStage; label: string }> = [
  { id: 'shape', label: '画' },
  { id: 'requirements', label: '需求' },
  { id: 'plan', label: '方案' },
  { id: 'build', label: '实施' },
  { id: 'deliver', label: '交付' },
  { id: 'verify', label: '验证' },
];

export interface DeliveryPlanChange {
  component: DeliveryRole;
  /** A path in the component's repository. */
  path: string;
  change: string;
  /** A file the change creates. */
  new: boolean;
  /** What the host found in the checkout when the plan was saved. */
  exists: boolean;
}
export interface DeliveryPlan {
  summary: string;
  changes: DeliveryPlanChange[];
  interfaces: string[];
  verification: string[];
  risks: string[];
}
export interface DeliveryState {
  /** The knowledge pack the page belongs to. */
  pack: string;
  /** How many messages the person has sent since the flow began; the host's own do not count. */
  said: number;
  /** The message in which a recording is being answered: that turn only says what was seen. */
  observing?: number;
  /** The delivery Skill was read. */
  skill?: boolean;
  located?: boolean;
  /** Knowledge sections read, by reference. */
  knowledge: string[];
  /** Commands run in each component's checkout. */
  read: Partial<Record<DeliveryRole, number>>;
  /** The requirements document, and the message during which it was saved. */
  requirements?: { title: string; said: number };
  plan?: DeliveryPlan & { said: number };
  /** Files written per component since the plan. */
  written: Partial<Record<DeliveryRole, string[]>>;
  applied: DeliveryRole[];
  /** Components with changes not yet published. */
  unpublished: DeliveryRole[];
  published: Array<{ component: DeliveryRole; branch?: string; mergeRequest?: string }>;
  guided?: boolean;
  /** The host has asked once for the ending that was left out. */
  followed?: boolean;
}

/** The stage a conversation is in, and whether it waits for the person's word. */
export function deliveryStage(
  state: DeliveryState | undefined,
  confirmPlan = true,
): { stage: DeliveryStage; waiting: boolean } {
  if (!state?.requirements) return { stage: 'shape', waiting: false };
  if (!state.plan) {
    const waiting = state.said <= state.requirements.said;
    return { stage: waiting ? 'requirements' : 'plan', waiting };
  }
  if (confirmPlan && state.said <= state.plan.said) return { stage: 'plan', waiting: true };
  if (!state.published.length || state.unpublished.length) return { stage: state.applied.length ? 'deliver' : 'build', waiting: false };
  return { stage: 'verify', waiting: false };
}
