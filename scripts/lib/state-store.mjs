/**
 * Atomic, invariant-enforcing state store for `.wpreplica/state.json`.
 *
 * Enforces WPReplica architectural rules in code:
 * 1. Phase 3+ requires `planApproved === true`.
 * 2. Phases 4..9 cannot be marked `done` without an existing Judge report with `verdict === "PASS"`.
 * 3. Exceeding MAX_JUDGE_CYCLES (3) automatically marks a phase `escalated_to_user`.
 * 4. Raw secrets are rejected before disk persistence.
 */

import fs from 'node:fs';
import path from 'node:path';
import { assertNoRawSecrets } from './secret-scrubber.mjs';

export const MAX_JUDGE_CYCLES = 3;

export const PHASE_NAMES = {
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
};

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
      completedAt: null
    };
  }
  return {
    schemaVersion: '1.0.0',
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
  const tempPath = `${statePath}.tmp.${process.pid}`;
  fs.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tempPath, statePath);
  return next;
}

export function startPhase(state, phaseNum) {
  const key = String(phaseNum);
  if (!state.phases[key]) {
    throw new Error(`Invalid phase number: ${phaseNum}`);
  }
  if (phaseNum >= 3 && !state.planApproved) {
    throw new Error(`Cannot start Phase ${phaseNum} (${PHASE_NAMES[phaseNum]}) before user approves MIGRATION_PLAN.md (planApproved must be true).`);
  }
  state.currentPhase = phaseNum;
  state.phases[key].status = 'in_progress';
  return state;
}

export function recordJudgeVerdict(state, phaseNum, { verdict, reportPath }) {
  const key = String(phaseNum);
  const phase = state.phases[key];
  if (!phase) throw new Error(`Invalid phase number: ${phaseNum}`);
  if (verdict !== 'PASS' && verdict !== 'FAIL') {
    throw new Error(`Judge verdict must be "PASS" or "FAIL", got "${verdict}"`);
  }

  phase.judgeCycles = (phase.judgeCycles || 0) + 1;
  phase.judgeVerdict = verdict;
  phase.verdictReport = reportPath || null;

  if (verdict === 'FAIL' && phase.judgeCycles >= MAX_JUDGE_CYCLES) {
    phase.status = 'escalated_to_user';
    state.status = 'escalated_to_user';
  }
  return state;
}

export function completePhase(state, phaseNum, { workspaceRoot = process.cwd() } = {}) {
  const key = String(phaseNum);
  const phase = state.phases[key];
  if (!phase) throw new Error(`Invalid phase number: ${phaseNum}`);

  if (phaseNum >= 4) {
    if (phase.judgeVerdict !== 'PASS') {
      throw new Error(`Phase ${phaseNum} (${phase.name}) is gated by wpreplica-judge and cannot be marked done without verdict "PASS".`);
    }
    if (!phase.verdictReport) {
      throw new Error(`Phase ${phaseNum} requires a valid verdictReport path before completion.`);
    }
    const resolvedReport = path.isAbsolute(phase.verdictReport)
      ? phase.verdictReport
      : path.resolve(workspaceRoot, phase.verdictReport);
    if (!fs.existsSync(resolvedReport)) {
      throw new Error(`Verdict report not found on disk: ${resolvedReport}`);
    }
    const parsedReport = JSON.parse(fs.readFileSync(resolvedReport, 'utf8'));
    if (parsedReport.verdict !== 'PASS') {
      throw new Error(`Verdict report ${resolvedReport} does not contain verdict === "PASS".`);
    }
  }

  phase.status = 'done';
  phase.completedAt = new Date().toISOString();
  if (phaseNum === 9) {
    state.status = 'completed';
  }
  return state;
}
