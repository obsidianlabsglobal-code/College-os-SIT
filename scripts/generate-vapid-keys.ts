// Prints a new Web Push (VAPID) key pair for phone alerts: NEXUS_PUSH_PUBLIC_KEY is the 65-byte uncompressed P-256 point
// and NEXUS_PUSH_PRIVATE_KEY the 32-byte private scalar, both base64url. Run once per deployment with
// `npx tsx scripts/generate-vapid-keys.ts`, put both lines and NEXUS_PUSH_SUBJECT (a mailto: or https: contact) in the
// server settings, and keep the private key server-side only. Changing the key pair later means every member turns phone
// alerts on again, because existing subscriptions are tied to the old public key.
// Node alone does the same: see vapidNodeOneLiner in lib/push.ts and docs/AI_AND_MESSAGING_PROVIDERS.md.
import { generateKeyPairSync } from "node:crypto";

export function generateVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).subarray(-65).toString("base64url"),
    privateKey: privateKey.export({ format: "jwk" }).d!,
  };
}

if (process.argv[1] && /generate-vapid-keys\.[cm]?[jt]s$/.test(process.argv[1])) {
  const keys = generateVapidKeys();
  console.log(`NEXUS_PUSH_PUBLIC_KEY=${keys.publicKey}`);
  console.log(`NEXUS_PUSH_PRIVATE_KEY=${keys.privateKey}`);
  console.log("NEXUS_PUSH_SUBJECT=mailto:office@your-college.example");
}
