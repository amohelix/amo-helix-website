import { drainDue } from "../../functions/lib/self-serve-delivery.js";

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(drainDue(env));
  },
};
