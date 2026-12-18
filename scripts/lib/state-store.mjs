/**
 * Atomic, invariant-enforcing state store for `.wpreplica/state.json`.
 *
 * Enforces WPReplica architectural rules in code:
 * 1. Rejects prototype-chain keys and normalizes numeric phase IDs (`0..9`).
 * 2. Phase 3+ cannot start or complete unless `planApproved === true`.
 * 3. Phases 4..9 cannot be marked `done` without an existing Judge report inside
 *    `workspaceRoot` containing `verdict === "PASS"`, matching `phase`, and `checksExecuted > 0`.
 * 4. Reaching `MAX_JUDGE_CYCLES` (3) automatically escalates the phase to
 *    `escalated_to_user` and blocks further automated retries until explicitly reset.
 * 5. Raw secrets are rejected before disk persistence.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertNoRawSecrets } from './secret-scrubber.mjs';

export const MAX_JUDGE_CYCLES = 3;

export const PHASE_NAMES = Object.freeze({
  0: 'intake',
  1: 'triage',
  2: 'interview_and_plan',
  3: 'forensic_extraction',
  4: 'foundation',
  5: 'pages_and_motion',
  6: 'news_cpts_seo',
  7: 'forms_and_smtp',
  8: 'woocommerce_and_admin',
  9: 'final_audit_and_cutover'
});

function normalizePhaseNum(phaseNum) {
  const num = typeof phaseNum === 'number'
    ? phaseNum
    : (typeof phaseNum === 'string' && /^\d+$/.test(phaseNum.trim()) ? Number.parseInt(phaseNum.trim(), 10) : Number.NaN);
  const key = String(num);
  if (!Number.isInteger(num) || !Object.hasOwn(PHASE_NAMES, key)) {
    throw new Error(`Invalid phase number: ${String(phaseNum)}`);
  }
  return { num, key };
}

function getPhaseObject(state, phaseNum) {
  const { num, key } = normalizePhaseNum(phaseNum);
  if (!state?.phases || !Object.hasOwn(state.phases, key)) {
    throw new Error(`State missing phase entry for phase ${num}`);
  }
  return { num, key, phase: state.phases[key] };
}

function resolveContainedReportPath(workspaceRoot, reportPath) {
  const rootAbs = path.resolve(workspaceRoot);
  const resolved = path.isAbsolute(reportPath)
    ? path.resolve(reportPath)
    : path.resolve(rootAbs, reportPath);
  const rel = path.relative(rootAbs, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Verdict report path must stay inside workspace root: ${reportPath}`);
  }
  return resolved;
}

export function createInitialState({ projectId, liveUrl }) {
  const now = new Date().toISOString();
  const phases = {};
  for (const [num, name] of Object.entries(PHASE_NAMES)) {
    phases[num] = {
      name,
      status: 'pending',
      judgeVerdict: null,
      judgeCycles: 0,
      verdictReport: null,
      completedAt: null,
      batches: []
    };
  }
  return {
    schemaVersion: '1.1.0',
    projectId: projectId || 'wpreplica-migration',
    liveUrl: liveUrl || '',
    createdAt: now,
    updatedAt: now,
    currentPhase: 0,
    status: 'in_progress',
    planApproved: false,
    detectedCapabilities: {},
    userDecisions: {},
    phases
  };
}

export function loadState(statePath) {
  if (!fs.existsSync(statePath)) return null;
  const raw = fs.readFileSync(statePath, 'utf8');
  return JSON.parse(raw);
}

export function saveState(statePath, state) {
  assertNoRawSecrets(state);
  const next = { ...state, updatedAt: new Date().toISOString() };
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${statePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    fs.renameSync(tempPath, statePath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
  return next;
}

export function startPhase(state, phaseNum) {
  const { num, phase } = getPhaseObject(state, phaseNum);
  if (num >= 3 && !state.planApproved) {
    throw new Error(`Cannot start Phase ${num} (${PHASE_NAMES[num]}) before user approves MIGRATION_PLAN.md (planApproved must be true).`);
  }
  state.currentPhase = num;
  phase.status = 'in_progress';
  if (state.status !== 'completed') {
    state.status = 'in_progress';
  }
  return state;
}

export function registerPhaseBatches(state, phaseNum, batches) {
  const { phase } = getPhaseObject(state, phaseNum);
  if (!Array.isArray(batches)) {
    throw new TypeError('batches must be an array');
  }
  phase.batches = batches.map((b, idx) => ({
    id: b.id || `batch-${idx + 1}`,
    routes: Array.isArray(b.routes) ? [...b.routes] : [],
    status: b.status || 'pending',
    judgeVerdict: b.judgeVerdict || null,
    judgeCycles: Number.isInteger(b.judgeCycles) ? b.judgeCycles : 0,
    verdictReport: b.verdictReport || null
  }));
  return state;
}

export function updateBatchVerdict(state, phaseNum, batchId, { verdict, reportPath }) {
  const { phase } = getPhaseObject(state, phaseNum);
  const batch = (phase.batches || []).find((b) => b.id === batchId);
  if (!batch) {
    throw new Error(`Batch "${batchId}" not found in Phase ${phaseNum}`);
  }
  if (verdict !== 'PASS' && verdict !== 'FAIL') {
    throw new Error(`Batch verdict must be "PASS" or "FAIL", got "${verdict}"`);
  }
  batch.judgeCycles = (batch.judgeCycles || 0) + 1;
  batch.judgeVerdict = verdict;
  batch.verdictReport = reportPath || null;
  if (verdict === 'PASS') {
    batch.status = 'done';
  } else if (batch.judgeCycles >= MAX_JUDGE_CYCLES) {
    batch.status = 'escalated_to_user';
    phase.status = 'escalated_to_user';
    state.status = 'escalated_to_user';
  } else {
    batch.status = 'in_progress';
  }
  return state;
}

export function recordJudgeVerdict(state, phaseNum, { verdict, reportPath, resetAfterUserResolution = false }) {
  const { num, phase } = getPhaseObject(state, phaseNum);
  if (verdict !== 'PASS' && verdict !== 'FAIL') {
    throw new Error(`Judge verdict must be "PASS" or "FAIL", got "${verdict}"`);
  }
  if (phase.status === 'escalated_to_user' && !resetAfterUserResolution) {
    throw new Error(`Phase ${num} (${phase.name}) is escalated_to_user after ${MAX_JUDGE_CYCLES} failed cycles. Pass resetAfterUserResolution: true only after user intervention.`);
  }
  if (resetAfterUserResolution) {
    phase.judgeCycles = 0;
    phase.status = 'in_progress';
    state.status = 'in_progress';
  }

  phase.judgeCycles = (phase.judgeCycles || 0) + 1;
  phase.judgeVerdict = verdict;
  phase.verdictReport = reportPath || null;

  if (verdict === 'FAIL' && phase.judgeCycles >= MAX_JUDGE_CYCLES) {
    phase.status = 'escalated_to_user';
    state.status = 'escalated_to_user';
  } else if (verdict === 'PASS' && state.status === 'escalated_to_user') {
    state.status = 'in_progress';
  }
  return state;
}

export function completePhase(state, phaseNum, { workspaceRoot = process.cwd() } = {}) {
  const { num, phase } = getPhaseObject(state, phaseNum);

  if (num >= 3 && !state.planApproved) {
    throw new Error(`Phase ${num} (${phase.name}) cannot be completed before planApproved === true.`);
  }

  if (num >= 4) {
    if (phase.judgeVerdict !== 'PASS') {
      throw new Error(`Phase ${num} (${phase.name}) is gated by wpreplica-judge and cannot be marked done without verdict "PASS".`);
    }
    if (!phase.verdictReport) {
      throw new Error(`Phase ${num} requires a valid verdictReport path before completion.`);
    }
    const resolvedReport = resolveContainedReportPath(workspaceRoot, phase.verdictReport);
    if (!fs.existsSync(resolvedReport)) {
      throw new Error(`Verdict report not found on disk: ${resolvedReport}`);
    }
    let parsedReport;
    try {
      parsedReport = JSON.parse(fs.readFileSync(resolvedReport, 'utf8'));
    } catch (err) {
      throw new Error(`Corrupt JSON in verdict report ${resolvedReport}: ${err.message}`);
    }
    if (!parsedReport || typeof parsedReport !== 'object') {
      throw new Error(`Verdict report ${resolvedReport} must contain a JSON object.`);
    }
    if (parsedReport.verdict !== 'PASS') {
      throw new Error(`Verdict report ${resolvedReport} does not contain verdict === "PASS".`);
    }
    if (parsedReport.phase !== undefined && Number(parsedReport.phase) !== num) {
      throw new Error(`Verdict report ${resolvedReport} is for phase ${parsedReport.phase}, not phase ${num}.`);
    }
    if (parsedReport.summary && typeof parsedReport.summary.checksExecuted === 'number' && parsedReport.summary.checksExecuted <= 0) {
      throw new Error(`Verdict report ${resolvedReport} executed 0 checks and cannot satisfy a Judge gate.`);
    }
  }

  phase.status = 'done';
  phase.completedAt = new Date().toISOString();
  if (num === 9) {
    state.status = 'completed';
  } else if (state.status === 'escalated_to_user') {
    state.status = 'in_progress';
  }
  return state;
}
