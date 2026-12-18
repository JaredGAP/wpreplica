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
  registerPhaseBatches,
  updateBatchVerdict,
  recordJudgeVerdict,
  completePhase
} from '../scripts/lib/state-store.mjs';

test('enforces plan approval, strict Judge PASS gates, phase binding, 3-cycle lock, prototype safety, and secret rejection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-state-'));
  const statePath = path.join(tmpDir, '.wpreplica', 'state.json');

  try {
    const state = createInitialState({ projectId: 'demo', liveUrl: 'https://demo.example' });
    saveState(statePath, state);
    assert.equal(loadState(statePath).projectId, 'demo');

    // Rejects prototype-chain keys
    assert.throws(() => startPhase(state, 'toString'), /Invalid phase number/);
    assert.throws(() => startPhase(state, 'constructor'), /Invalid phase number/);

    // Cannot start OR complete Phase 3+ before planApproved === true
    assert.throws(() => startPhase(state, 3), /planApproved/);
    assert.throws(() => completePhase(state, 3, { workspaceRoot: tmpDir }), /planApproved/);

    state.planApproved = true;
    startPhase(state, '4'); // string numeric phase normalized to int
    assert.equal(state.currentPhase, 4);

    // Cannot complete Phase 4 without Judge PASS verdict
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /wpreplica-judge/);

    const reportsDir = path.join(tmpDir, '.wpreplica', 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const failReport = path.join(reportsDir, 'phase-4-fail.json');
    fs.writeFileSync(failReport, JSON.stringify({ phase: 4, verdict: 'FAIL', summary: { checksExecuted: 3 } }));

    // 3 FAIL cycles -> escalates and blocks further automated retries
    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    assert.equal(state.phases['4'].status, 'escalated_to_user');
    assert.throws(() => recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport }), /escalated_to_user/);

    // Rejects wrong-phase report, 0-check report, corrupt JSON, and outside-workspace report
    const wrongPhaseReport = path.join(reportsDir, 'phase-5-pass.json');
    fs.writeFileSync(wrongPhaseReport, JSON.stringify({ phase: 5, verdict: 'PASS', summary: { checksExecuted: 3 } }));
    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: wrongPhaseReport, resetAfterUserResolution: true });
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /is for phase 5, not phase 4/);

    const zeroCheckReport = path.join(reportsDir, 'phase-4-zero.json');
    fs.writeFileSync(zeroCheckReport, JSON.stringify({ phase: 4, verdict: 'PASS', summary: { checksExecuted: 0 } }));
    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: zeroCheckReport });
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /executed 0 checks/);

    const corruptReport = path.join(reportsDir, 'corrupt.json');
    fs.writeFileSync(corruptReport, '{not valid json');
    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: corruptReport });
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /Corrupt JSON/);

    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: '../outside.json' });
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /stay inside workspace root/);

    // Valid Phase 4 PASS unlocks completion
    const pass4 = path.join(reportsDir, 'phase-4-verdict.json');
    fs.writeFileSync(pass4, JSON.stringify({ phase: 4, verdict: 'PASS', summary: { checksExecuted: 3 } }));
    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: pass4 });
    completePhase(state, 4, { workspaceRoot: tmpDir });
    assert.equal(state.phases['4'].status, 'done');

    // Batch tracking in Phase 5
    registerPhaseBatches(state, 5, [{ id: 'batch-1', routes: ['/', '/about'] }]);
    updateBatchVerdict(state, 5, 'batch-1', { verdict: 'PASS', reportPath: '.wpreplica/reports/b1.json' });
    assert.equal(state.phases['5'].batches[0].status, 'done');

    // String '9' properly marks overall migration completed
    const pass9 = path.join(reportsDir, 'phase-9-verdict.json');
    fs.writeFileSync(pass9, JSON.stringify({ phase: 9, verdict: 'PASS', summary: { checksExecuted: 9 } }));
    recordJudgeVerdict(state, '9', { verdict: 'PASS', reportPath: pass9 });
    completePhase(state, '9', { workspaceRoot: tmpDir });
    assert.equal(state.status, 'completed');

    // Secret guardrails block both sensitive keys and credential URLs
    state.liveUrl = 'https://admin:SecretPass@staging.example';
    assert.throws(() => saveState(statePath, state), /Security guardrail violation/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
