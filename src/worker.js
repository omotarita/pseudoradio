import { createApp } from "./app.js";

const app = createApp();
export default { fetch: (request, env, ctx) => app.fetch(request, env, ctx) };
