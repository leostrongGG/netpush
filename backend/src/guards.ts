export function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

export function parseId(value: unknown): number | null {
  const id = typeof value === "string" && /^[1-9][0-9]{0,9}$/.test(value) ? Number(value) : value;
  return validId(id) ? id : null;
}

export function ticketzOrigin(value: string, frontend = false): string {
  const url = new URL(value);
  const docker = /^http:\/\/[a-zA-Z][a-zA-Z0-9_-]{0,62}(:[0-9]{1,5})?\/?$/.test(value);
  const https = /^https:\/\/[a-zA-Z0-9.-]+(:[0-9]{1,5})?\/?$/.test(value);
  if ((!https && (frontend || !docker || url.hostname.includes("."))) || url.port === "0") {
    throw new Error("Use HTTPS ou o serviço interno do Docker para o Ticketz");
  }
  return url.origin;
}

export function validJrt(value: unknown): value is string {
  return typeof value === "string" && /^jrt=[A-Za-z0-9._~-]{1,8192}$/.test(value);
}

export function logField(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return "-";
  return String(value).slice(0, 96).replace(/[^a-zA-Z0-9_.:-]/g, "_");
}

export function safeError(error: any) {
  if (Number.isInteger(error?.response?.status)) return error.response.status;
  const code = error?.code;
  return typeof code === "string" && /^[A-Z0-9_]{2,32}$/.test(code) ? code : "erro";
}
