import { readPlan } from '../plugin/web-ai-bridge/core/plan.mjs';
import { stable } from '../plugin/web-ai-bridge/core/media.mjs';

// In creative mode the model chooses the edit. Bind submission to the last
// successful preview, then let the local queue recheck the live project.
export function createCreativeCheck(submit) {
  let validated;
  const key = text => {
    const { plan } = readPlan(text);
    return stable({ version: plan.openfilm_plan, project: plan.project, rev: plan.rev, ops: plan.ops });
  };
  return {
    reset() { validated=undefined; },
    onValidated(text, result) {
      validated = result.ok ? key(text) : undefined;
    },
    async submit(text) {
      let matches = false;
      try { matches = !!validated && validated === key(text); } catch { /* request another preview */ }
      if (!matches) return { ok: false, errors: ['请先调用 validate_plan 预检当前方案，通过后原样提交。'] };
      return submit(text);
    },
  };
}

// A controlled correction experiment. The first response must actually reject
// the test out-point. A different successful plan cannot count as a repair.
export function trailerOps(end) {
  return [{ op: 'props', edits: [
    { clip: 'cut-8-C', prop: 'at', value: 6.5 },
    { clip: 'cut-7-D', prop: 'at', value: 7 },
    { clip: 'cut-7-D', prop: 'end', value: end },
    { clip: 'bgm', prop: 'volume', value: 0.2 },
  ] }];
}

export function createTrailerCheck(input, submit, notify) {
  let stage = 'waiting';
  const matches = (text, end) => {
    try {
      const { plan } = readPlan(text);
      return plan.openfilm_plan === 1 && plan.project === input.projectId &&
        plan.rev === input.rev && stable(plan.ops) === stable(trailerOps(end));
    } catch { return false; }
  };
  return {
    onValidated(text, result) {
      if (!result.ok && matches(text, 9) && result.errors?.some(e => e.includes('cut-7-D 的出点为 9s，素材时长为 2.5s'))) {
        stage = 'rejected';
        notify(stage);
      } else if (stage === 'rejected' && result.ok && matches(text, 2.5)) {
        stage = 'corrected';
        notify(stage);
      }
    },
    async submit(text) {
      if (stage !== 'corrected' || !matches(text, 2.5)) {
        return { ok: false, errors: ['请先按测试指令预检原方案，再只修正越界出点，重新预检通过后原样提交。'] };
      }
      return submit(text);
    },
  };
}
