import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createInitialState,
  saveState,
  loadState,
  startPhase,
  registerPhaseBatches,
  updateBatchVerdict,
  recordJudgeVerdict,
  recordPhaseEvidence,
  aggregatePhaseBatches,
  completePhase
} from '../scripts/lib/state-store.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

test('saveState retries transient EPERM/EBUSY renames on Windows/SMB and cleans up temp files on failure', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-state-retry-'));
  const statePath = path.join(tmpDir, '.wpreplica', 'state.json');
  try {
    const state = createInitialState({ projectId: 'retry-demo', liveUrl: 'https://demo.example' });
    assert.equal(state.schemaVersion, '1.1.0');

    // Succeeds on 3rd attempt after EPERM + EBUSY
    let attempts = 0;
    const sleeps = [];
    saveState(statePath, state, {
      renameSync(src, dst) {
        attempts += 1;
        if (attempts === 1) { const e = new Error('locked'); e.code = 'EPERM'; throw e; }
        if (attempts === 2) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
        fs.renameSync(src, dst);
      },
      sleepSync(ms) { sleeps.push(ms); }
    });
    assert.equal(attempts, 3);
    assert.deepEqual(sleeps, [50, 100]);
    assert.equal(loadState(statePath).schemaVersion, '1.1.0');

    // Exhausts 5 attempts on persistent EBUSY and deletes temp file
    let ebusyAttempts = 0;
    assert.throws(() => saveState(statePath, state, {
      renameSync() { ebusyAttempts += 1; const e = new Error('busy'); e.code = 'EBUSY'; throw e; },
      sleepSync() {}
    }), /busy/);
    assert.equal(ebusyAttempts, 5);
    const leftovers = fs.readdirSync(path.dirname(statePath)).filter((f) => f.includes('.tmp.'));
    assert.equal(leftovers.length, 0);

    // Non-transient error (ENOENT) fails immediately without retrying
    let enoentAttempts = 0;
    assert.throws(() => saveState(statePath, state, {
      renameSync() { enoentAttempts += 1; const e = new Error('missing'); e.code = 'ENOENT'; throw e; },
      sleepSync() {}
    }), /missing/);
    assert.equal(enoentAttempts, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('aggregatePhaseBatches, completePhase auto-consolidation, and CLI aggregate-batches work seamlessly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-state-agg-'));
  const statePath = path.join(tmpDir, '.wpreplica', 'state.json');
  const reportsDir = path.join(tmpDir, '.wpreplica', 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  try {
    const b1Report = path.join(reportsDir, 'phase-5-batch-1-verdict.json');
    const b2Report = path.join(reportsDir, 'phase-5-batch-2-verdict.json');
    fs.writeFileSync(b1Report, JSON.stringify({
      phase: 5, batchId: 'batch-1', mode: 'visual', verdict: 'PASS',
      summary: { routesChecked: 2, checksExecuted: 6, minVisualSimilarity: 96.2, requiredVisualSimilarity: 95, consoleErrors: 0, brokenAssets: 0, maxOverflowPx: 0, maxMobileOverflowPx: 0, maxHeightDeltaPx: 5 },
      warnings: [{ type: 'live-site-horizontal-overflow', route: '/', viewport: 'desktop', liveSiteHorizontalOverflowPx: 40 }],
      defects: []
    }));
    fs.writeFileSync(b2Report, JSON.stringify({
      phase: 5, batchId: 'batch-2', mode: 'visual', verdict: 'PASS',
      summary: { routesChecked: 1, checksExecuted: 3, minVisualSimilarity: 95.4, requiredVisualSimilarity: 95, consoleErrors: 0, brokenAssets: 0, maxOverflowPx: 0, maxMobileOverflowPx: 0, maxHeightDeltaPx: 14 },
      warnings: [],
      defects: []
    }));

    const state = createInitialState({ projectId: 'agg-demo', liveUrl: 'https://demo.example' });
    state.planApproved = true;
    startPhase(state, 5);
    registerPhaseBatches(state, 5, [
      { id: 'batch-1', routes: ['/', '/about'] },
      { id: 'batch-2', routes: ['/contact'] }
    ]);
    updateBatchVerdict(state, 5, 'batch-1', { verdict: 'PASS', reportPath: '.wpreplica/reports/phase-5-batch-1-verdict.json' });
    updateBatchVerdict(state, 5, 'batch-2', { verdict: 'PASS', reportPath: '.wpreplica/reports/phase-5-batch-2-verdict.json' });
    saveState(statePath, state);

    // CLI aggregate-batches produces consolidated report and updates state.json
    const cliOut = path.join(reportsDir, 'phase-5-verdict.json');
    const stdout = execFileSync(process.execPath, [
      path.join(REPO_ROOT, 'scripts', 'state-cli.mjs'),
      'aggregate-batches',
      '--phase', '5',
      '--out', cliOut,
      '--state', statePath,
      '--workspace', tmpDir
    ], { encoding: 'utf8' });
    const parsedOut = JSON.parse(stdout);
    assert.equal(parsedOut.verdict, 'PASS');
    assert.equal(parsedOut.batchesAggregated, 2);
    assert.equal(parsedOut.checksExecuted, 9);

    const writtenVerdict = JSON.parse(fs.readFileSync(cliOut, 'utf8'));
    assert.equal(writtenVerdict.aggregatedFromBatches, true);
    assert.equal(writtenVerdict.summary.minVisualSimilarity, 95.4);
    assert.equal(writtenVerdict.summary.maxHeightDeltaPx, 14);
    assert.equal(writtenVerdict.warnings.length, 1);

    // Direct completePhase auto-consolidates when no phase-level verdictReport exists yet
    const autoState = loadState(statePath);
    autoState.phases['5'].verdictReport = null;
    autoState.phases['5'].judgeVerdict = null;
    completePhase(autoState, 5, { workspaceRoot: tmpDir });
    assert.equal(autoState.phases['5'].status, 'done');
    assert.equal(autoState.phases['5'].judgeVerdict, 'PASS');
    assert.equal(autoState.schemaVersion, '1.1.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
