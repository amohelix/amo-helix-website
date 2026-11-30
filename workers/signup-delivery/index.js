import { drainDue } from "../../functions/lib/self-serve-delivery.js";
import { reconcileSubscriptions } from "../../functions/lib/subscription-reconciliation.js";

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil((async () => {
      await drainDue(env);
      if (_event.cron === "*/15 * * * *") await reconcileSubscriptions(env);
    })());
  },
};
