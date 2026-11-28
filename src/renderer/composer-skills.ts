import type { ProviderSkill, ProviderSkillDiscovery, WorkspaceSkill } from '../shared/skills';
import type { ElementMention } from '../shared/types';
import { composerCommands } from './composer-commands';

/** Inline references keep a page element or a Skill and its selected source. */
export type ComposerToken = ElementMention | { skill: string; source?: 'local' | 'provider' };
export const MAX_SKILLS = 3;

interface Segment {
  type: 'text' | 'token';
  text: string;
  value?: ComposerToken;
}

export function isSkillToken(
  value?: ComposerToken,
): value is { skill: string; source?: 'local' | 'provider' } {
  return !!value && 'skill' in value;
}

/** Skills referenced by `/name` tokens in the draft, in order of appearance. */
export function referencedSkills(segments: readonly Segment[]) {
  const names = segments.flatMap((segment) =>
    segment.type === 'token' && isSkillToken(segment.value) ? [segment.value.skill] : [],
  );
  return [...new Set(names)];
}

/** Skills the `/` menu offers for what has been typed after the slash. A path is not a Skill query. */
export function slashSkillOptions(
  skills: readonly ProviderSkill[],
  discovery: ProviderSkillDiscovery | undefined,
  query: string,
) {
  if (discovery?.status !== 'ready' || !/^[a-zA-Z0-9:._-]*$/.test(query)) return [];
  const prefix = query.toLowerCase();
  const seen = new Set<string>();
  return skills.filter((skill) => {
    if (seen.has(skill.name)) return false;
    seen.add(skill.name);
    return skill.userInvocable && skill.name.toLowerCase().startsWith(prefix);
  });
}

export function slashAllSkills(
  local: readonly WorkspaceSkill[],
  provider: readonly ProviderSkill[],
  discovery: ProviderSkillDiscovery | undefined,
  query: string,
) {
  if (!/^[a-zA-Z0-9:._-]*$/.test(query)) return [];
  const reserved = new Set<string>(composerCommands.map((item) => item.name));
  const owned = slashSkillOptions(provider, discovery, '').map((skill) => ({
    ...skill,
    key: `provider:${skill.name}`,
    tokenName: reserved.has(skill.name) ? `skill:${skill.name}` : skill.name,
  }));
  const ownedNames = new Set(owned.map((skill) => skill.name));
  const shared = local
    .filter((skill) => skill.availability === 'usable')
    .map((skill) => ({
      ...skill,
      source: 'local' as const,
      key: `local:${skill.name}`,
      tokenName:
        reserved.has(skill.name) || ownedNames.has(skill.name) ? `local:${skill.name}` : skill.name,
    }));
  const prefix = query.toLowerCase();
  return [...owned, ...shared].filter(
    (skill) =>
      skill.name.toLowerCase().startsWith(prefix) ||
      skill.tokenName.toLowerCase().startsWith(prefix),
  );
}

export function skillReference(
  skill: { name: string; tokenName: string; source: 'local' | 'provider' },
  trigger: '$' | '/' = '$',
) {
  return {
    type: 'token' as const,
    text: trigger === '/' ? `/${skill.tokenName}` : `$${skill.name}`,
    value: { skill: skill.name, source: skill.source },
  };
}

export interface SkillSubmission {
  /** The task without its `/name` references. */
  text: string;
  /** The task as typed. Present only when it differs from `text`. */
  displayText?: string;
  selectedSkills: string[];
  /** Only Skills owned by the CLI carry metadata. The host looks the others up in the workspace. */
  selectedSkillMetadata: Array<{
    name: string;
    providerId: string;
    providerPath?: string;
    contentHash?: string;
  }>;
}

/**
 * Validate each Skill against its own source before handing the draft to the host.
 */
export function buildSkillSubmission(input: {
  segments: readonly Segment[];
  picked: readonly string[];
  localSkills: readonly WorkspaceSkill[];
  providerSkills: readonly ProviderSkill[];
  discovery?: ProviderSkillDiscovery;
}): SkillSubmission | { error: string } {
  const referenced = referencedSkills(input.segments);
  const localReferences = input.segments.flatMap((segment) =>
    segment.type === 'token' && isSkillToken(segment.value) && segment.value.source === 'local'
      ? [segment.value.skill]
      : [],
  );
  const picked = input.picked.filter((name) => !referenced.includes(name));
  const selectedSkills = [...picked, ...referenced];
  if (selectedSkills.length > MAX_SKILLS) return { error: `最多选择 ${MAX_SKILLS} 个 Skill` };
  const owned = referenced
    .filter((name) => !localReferences.includes(name))
    .map((name) =>
      input.discovery?.status === 'ready'
        ? input.providerSkills.find((skill) => skill.name === name && skill.userInvocable)
        : undefined,
    );
  const local = (name: string) =>
    input.localSkills.some((skill) => skill.name === name && skill.availability === 'usable');
  if (owned.includes(undefined) || ![...picked, ...localReferences].every(local))
    return { error: '引用的 Skill 当前不可用，请刷新或移除引用后重试。' };
  const text = (skipSkills: boolean) =>
    input.segments
      .map((segment) =>
        skipSkills && segment.type === 'token' && isSkillToken(segment.value) ? '' : segment.text,
      )
      .join('')
      .trim();
  return {
    text: text(true),
    ...(referenced.length ? { displayText: text(false) } : {}),
    selectedSkills,
    selectedSkillMetadata: owned.flatMap((skill) =>
      skill
        ? [
            {
              name: skill.name,
              providerId: skill.provider.id,
              ...(skill.providerPath === undefined ? {} : { providerPath: skill.providerPath }),
              ...(skill.contentHash === undefined ? {} : { contentHash: skill.contentHash }),
            },
          ]
        : [],
    ),
  };
}
