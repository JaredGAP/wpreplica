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
  recordPhaseEvidence,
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

    // 3 FAIL cycles -> escalates and blocks BOTH startPhase AND recordJudgeVerdict until explicit reset
    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport });
    assert.equal(state.phases['4'].status, 'escalated_to_user');
    assert.throws(() => startPhase(state, 4), /escalated_to_user/);
    assert.throws(() => recordJudgeVerdict(state, 4, { verdict: 'FAIL', reportPath: failReport }), /escalated_to_user/);

    // Rejects forged minimal { verdict: "PASS" } missing phase or summary.checksExecuted
    const forgedPass = path.join(reportsDir, 'forged.json');
    fs.writeFileSync(forgedPass, JSON.stringify({ verdict: 'PASS' }));
    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: forgedPass, resetAfterUserResolution: true });
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /must declare phase === 4/);

    // Rejects wrong-phase report, 0-check report, corrupt JSON, and outside-workspace report
    const wrongPhaseReport = path.join(reportsDir, 'phase-5-pass.json');
    fs.writeFileSync(wrongPhaseReport, JSON.stringify({ phase: 5, verdict: 'PASS', summary: { checksExecuted: 3 } }));
    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: wrongPhaseReport });
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /must declare phase === 4/);

    const zeroCheckReport = path.join(reportsDir, 'phase-4-zero.json');
    fs.writeFileSync(zeroCheckReport, JSON.stringify({ phase: 4, verdict: 'PASS', summary: { checksExecuted: 0 } }));
    recordJudgeVerdict(state, 4, { verdict: 'PASS', reportPath: zeroCheckReport });
    assert.throws(() => completePhase(state, 4, { workspaceRoot: tmpDir }), /checksExecuted > 0/);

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

    // Batch tracking in Phase 5: incomplete batches block completePhase; 3 batch FAILs lock escalation
    registerPhaseBatches(state, 5, [{ id: 'batch-1', routes: ['/'] }, { id: 'batch-2', routes: ['/about'] }]);
    const pass5 = path.join(reportsDir, 'phase-5-verdict.json');
    fs.writeFileSync(pass5, JSON.stringify({ phase: 5, verdict: 'PASS', summary: { checksExecuted: 6 } }));
    recordJudgeVerdict(state, 5, { verdict: 'PASS', reportPath: pass5 });
    assert.throws(() => completePhase(state, 5, { workspaceRoot: tmpDir }), /batches remain incomplete/);

    updateBatchVerdict(state, 5, 'batch-1', { verdict: 'PASS', reportPath: '.wpreplica/reports/b1.json' });
    updateBatchVerdict(state, 5, 'batch-2', { verdict: 'FAIL', reportPath: failReport });
    updateBatchVerdict(state, 5, 'batch-2', { verdict: 'FAIL', reportPath: failReport });
    updateBatchVerdict(state, 5, 'batch-2', { verdict: 'FAIL', reportPath: failReport });
    assert.throws(() => updateBatchVerdict(state, 5, 'batch-2', { verdict: 'FAIL', reportPath: failReport }), /escalated_to_user/);
    updateBatchVerdict(state, 5, 'batch-2', { verdict: 'PASS', reportPath: pass5, resetAfterUserResolution: true });
    completePhase(state, 5, { workspaceRoot: tmpDir });
    assert.equal(state.phases['5'].status, 'done');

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


test('supports recordPhaseEvidence and audited overrideReason when a proven live-site defect is documented', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-state-override-'));
  try {
    const state = createInitialState({ projectId: 'override-demo', liveUrl: 'https://demo.example' });
    state.planApproved = true;

    recordPhaseEvidence(state, 6, {
      label: 'seo-redirects-check',
      reportPath: '.wpreplica/reports/phase-6-seo.json',
      note: 'Verified 42 redirects and hreflang pairs',
      metrics: { redirectsChecked: 42 }
    });
    assert.equal(state.phases['6'].evidence.length, 1);
    assert.equal(state.phases['6'].evidence[0].label, 'seo-redirects-check');

    const reportsDir = path.join(tmpDir, '.wpreplica', 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const failReport = path.join(reportsDir, 'phase-5-fail.json');
    fs.writeFileSync(failReport, JSON.stringify({ phase: 5, verdict: 'FAIL', summary: { checksExecuted: 3 } }));

    recordJudgeVerdict(state, 5, { verdict: 'FAIL', reportPath: failReport });

    // Short/empty override reason MUST be rejected
    assert.throws(
      () => completePhase(state, 5, { workspaceRoot: tmpDir, overrideReason: 'too short' }),
      /at least 10 characters/
    );

    // Valid documented override reason STILL checks phase + checksExecuted > 0 and leaves permanent audit trail
    completePhase(state, 5, {
      workspaceRoot: tmpDir,
      overrideReason: 'Approved by user: live WordPress footer has unfixable third-party widget drift'
    });
    assert.equal(state.phases['5'].status, 'done');
    assert.equal(state.phases['5'].override.originalVerdict, 'FAIL');
    assert.match(state.phases['5'].override.reason, /Approved by user/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
