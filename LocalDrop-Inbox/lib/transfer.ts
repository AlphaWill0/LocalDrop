export const blockSize = 4 * 1024 * 1024;
export const uploadSize = 1024 * 1024;

export type Transfer = {
  id: string;
  name: string;
  size: number;
  offset: number;
  status: "uploading" | "ready" | "saved";
  updated: number;
  path: string | null;
};

export async function digest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}
