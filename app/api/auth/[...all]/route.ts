import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "../../../../lib/auth";
import { authPathOpen } from "../../../../lib/auth-doors";

const handler = toNextJsHandler(auth);
const open = (run: (request: Request) => Promise<Response>) => async (request: Request) =>
  authPathOpen(new URL(request.url).pathname) ? run(request) : new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

export const GET = open(handler.GET);
export const POST = open(handler.POST);
