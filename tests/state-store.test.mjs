import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createInitialState,
  saveState,
  loadState,
  startPhase,
  recordJudgeVerdict,
  completePhase
} from '../scripts/lib/state-store.mjs';

test('enforces plan approval, Judge PASS gate, 3-cycle escalation, and secret rejection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-state-'));
  const statePath = path.join(tmpDir, '.wpreplica', 'state.json');

  try {
    const state = createInitialState({ projectId: 'demo', liveUrl: 'https://demo.example' });
    saveState(statePath, state);
    assert.equal(loadState(statePath).projectId, 'demo');

    // Cannot start Phase 3 before planApproved === true
    assert.throws(() => startPhase(state, 3), /planApproved/);

    state.planApproved = true;
    startPhase(state, 4);

    // Cannot complete Phase 4 without Judge PASS verdict
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /wpreplica-judge/);

    // Record 3 FAIL cycles -> automatically escalates to user
    const failReport = path.join(tmpDir, '.wpreplica', 'reports', 'phase-4-fail.json');
    fs.mkdirSync(path.dirname(failReport), { recursive: true });
    fs.writeFileSync(failReport, JSON.stringify({ verdict: 'FAIL' }));

    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    assert.equal(state.phases['4'].status, 'in_progress');
    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    assert.equal(state.phases['4'].status, 'escalated_to_user');
    assert.equal(state.status, 'escalated_to_user');

    // Cannot pass with a report that still says FAIL
    state.phases['4'].judgeVerdict = 'PASS';
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /does not contain verdict === "PASS"/);

    // Valid PASS report unlocks completion
    const passReport = path.join(tmpDir, '.wpreplica', 'reports', 'phase-4-pass.json');
    fs.writeFileSync(passReport, JSON.stringify({ verdict: 'PASS' }));
    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: passReport });
    completePhase(state, 4, { workspaceRoot: tmpDir });
    assert.equal(state.phases['4'].status, 'done');

    // Secret guardrail rejects saving raw password fields in state.json
    state.userDecisions.smtp_password = 'raw-unredacted-password';
    assert.throws(() => saveState(statePath, state), /Security guardrail violation/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
