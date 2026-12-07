import { drainDue } from "../../functions/lib/self-serve-delivery.js";
import { reconcileSubscriptions } from "../../functions/lib/subscription-reconciliation.js";

export default {
  async scheduled(_event, env, ctx) {
    if (env.SELF_SERVE_SIGNUP_ENABLED !== "true") return;
    ctx.waitUntil(_event.cron === "*/15 * * * *"
      ? reconcileSubscriptions(env)
      : drainDue(env));
  },
};
