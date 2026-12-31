// The monthly limit for calls that are paid per use. A subscription CLI has no price here and never comes through this file.
import { RELOAD } from './ai-config.mjs';
import { AppError } from './errors.mjs';
import { AS_OF } from './pricing.mjs';

export function createSpend({ db, monthlyBudgetUsd = 10, now = () => new Date() }) {
  const month = () => now().toISOString().slice(0, 7);
  return {
    /** Checks the limit and writes the reservation in one transaction, so two calls at once cannot both take the last of it. */
    reserve: (kind, model, est_usd) => db.tx(() => {
      const m = month();
      if (est_usd > 0 && monthlyBudgetUsd > 0 && db.monthSpend(m) + est_usd > monthlyBudgetUsd + 1e-9) throw new AppError(429, `Monthly local budget limit reached. Raise MONTHLY_BUDGET_USD in .env, then ${RELOAD}.`, 'budget_limit');
      return db.addSpend({ month: m, kind, model, est_usd }).id;
    }),
    settle: (id, status, actual_usd) => db.setSpend(id, { status, actual_usd }),
    budget: () => ({ spent_usd: Math.round(db.monthSpend(month()) * 1e4) / 1e4, limit_usd: monthlyBudgetUsd, as_of: AS_OF }),
  };
}
