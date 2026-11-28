import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spokenTurnModel } from '../src/main/spoken-turn';
import type { ModelOption } from '../src/shared/usage';

const option = (model: string, efforts: string[] = ['low', 'high']): ModelOption => ({
  id: model,
  model,
  name: model,
  description: '',
  isDefault: false,
  efforts: efforts.map((id) => ({ id, description: '' })),
});
const models = [option('opus'), option('sonnet'), option('haiku')];
const spoken = {
  spoken: true,
  enabled: true,
  agent: 'claude' as const,
  packPage: false,
  recording: false,
  models,
};

test('a spoken turn of Claude Code runs on Sonnet at low effort, and nothing else changes its model', () => {
  assert.deepEqual(spokenTurnModel(spoken), { model: 'sonnet', effort: 'low' });
  // Before the list of models has been read, the alias every Claude Code knows.
  assert.deepEqual(spokenTurnModel({ ...spoken, models: [] }), { model: 'sonnet', effort: 'low' });
  assert.deepEqual(spokenTurnModel({ ...spoken, models: [option('sonnet', [])] }), {
    model: 'sonnet',
  });
  // A typed turn, the setting off, another CLI, a recording: the chosen model stays.
  assert.equal(spokenTurnModel({ ...spoken, spoken: false }), undefined);
  assert.equal(spokenTurnModel({ ...spoken, enabled: false }), undefined);
  assert.equal(spokenTurnModel({ ...spoken, agent: 'codex' }), undefined);
  assert.equal(spokenTurnModel({ ...spoken, recording: true }), undefined);
  // A page of a business knowledge pack keeps the model chosen for that work.
  assert.equal(spokenTurnModel({ ...spoken, packPage: true }), undefined);
});
