// Engångslänkens token i Puls & kvalitetsmätningen. Isomorf: används av hanterarna (uppslaget) och utskicket (campaign.ts).
import { sha256Hex } from "@/features/rost/sha256";

/**
 * SHA-256 av token (hex) – samma som pulse_invites.tokenHash. Web Crypto när det finns, annars samma beräkning i ren
 * TypeScript (sha256Hex, som röstlänken i voiceTokenHash) – prototypen kan öppnas från en sida utan https, där Web Crypto
 * saknas, och länken ska ändå fungera.
 */
export async function pulseTokenHash(token: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256Hex(token);
  const buf = await subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
