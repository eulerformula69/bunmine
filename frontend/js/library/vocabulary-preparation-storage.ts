import type { Report, Scope, SavedPlan } from "./vocabulary-preparation-model.js";
import { scopeKey } from "./episode-range.js";

export function preparationStorage(seriesId: string | number | undefined) {
    const rangeKey = `bunmine.preparation.range.${seriesId}`;
    const planKey = `bunmine.preparation.plan.${seriesId}`;
    const reportKey = (scope: Scope) => `bunmine.preparation.report.v1.${seriesId}.${scopeKey(scope)}`;
    const planIds = (plan: SavedPlan | undefined) => JSON.stringify([...(plan?.selected || [])].sort());

    function read<T>(key: string): T | undefined {
        try { return JSON.parse(localStorage.getItem(key) || "null") || undefined; }
        catch { return undefined; }
    }

    return {
        loadPlan: () => read<SavedPlan>(planKey),
        loadRange: () => read<Scope>(rangeKey),
        loadReport(scope: Scope, plan: SavedPlan | undefined): Report | undefined {
            const saved = read<{planIds: string; report: Report}>(reportKey(scope));
            if (saved?.planIds === planIds(plan) && Array.isArray(saved.report?.rows) && typeof saved.report.revision === "string") return saved.report;
            return undefined;
        },
        saveReport(scope: Scope, plan: SavedPlan | undefined, report: Report) {
            try { localStorage.setItem(rangeKey, JSON.stringify(scope)); } catch { /* optional storage */ }
            try { localStorage.setItem(reportKey(scope), JSON.stringify({report, planIds: planIds(plan)})); } catch { /* optional storage */ }
        },
        savePlan(plan: SavedPlan) {
            localStorage.setItem(planKey, JSON.stringify(plan));
        },
        hasSavedPlanOrRange() {
            try { return Boolean(localStorage.getItem(rangeKey) || localStorage.getItem(planKey)); }
            catch { return false; }
        },
    };
}
