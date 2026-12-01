import { scope } from "../../lib/scope";
import { collegeLogo } from "../../lib/institution-profile";

// ID-011: the college's logo, for its own signed-in members only (the sign-in and Get the app pages are not per college, so
// the logo is never public). The stored type was read from the file's bytes, and the browser is told not to guess another.
// The header links it with a version stamp, so a replaced logo is fetched afresh.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const secure = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" };
  let logo: Awaited<ReturnType<typeof collegeLogo>> = null;
  try {
    logo = await collegeLogo(await scope(query.get("institution"), query.get("role")));
  } catch {
    return new Response(null, { status: 404, headers: { ...secure, "Cache-Control": "private, no-store" } });
  }
  if (!logo) return new Response(null, { status: 404, headers: { ...secure, "Cache-Control": "private, no-store" } });
  const extension = logo.mime === "image/png" ? "png" : logo.mime === "image/webp" ? "webp" : "jpg";
  return new Response(new Uint8Array(logo.bytes), { headers: { ...secure, "Content-Type": logo.mime, "Cache-Control": "private, max-age=3600",
    "Content-Disposition": `inline; filename="college-logo.${extension}"` } });
}
