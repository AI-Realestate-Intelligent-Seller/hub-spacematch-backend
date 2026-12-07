import { z } from "zod";
import { getSetting, setSetting } from "./setting.service.js";

const key = "auth:loginDomains";
const defaults = ["linchpinglobal.net", "gmail.com"];
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const loginDomainsInput = z.object({
  domains: z.array(z.string().trim().toLowerCase()
    .transform(value => value.replace(/^@+/, "").trim())
    .pipe(z.string().max(253).regex(domainPattern, "Enter a valid email domain, such as example.com.")))
    .min(1, "Add at least one email domain.")
    .max(100)
    .transform(domains => [...new Set(domains)]),
}).strict();

export async function getLoginDomains(): Promise<string[]> {
  return getSetting(key, defaults);
}

export async function saveLoginDomains(domains: string[], updatedBy: string): Promise<string[]> {
  await setSetting(key, domains, updatedBy);
  return domains;
}
