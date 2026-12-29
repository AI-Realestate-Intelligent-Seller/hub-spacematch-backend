// Zenlist (the client search portal): partner OAuth. Zenlist has no public API yet, so every address comes from settings
// (ZENLIST_AUTH_URL, ZENLIST_TOKEN_URL, optional ZENLIST_API_URL + ZENLIST_PROFILE_PATH and ZENLIST_REVOKE_URL) together with
// the partner client id and secret. Until those are set the connection shows as not set up.
import { config } from "../../config/index.js";
import { partnerOAuthClient } from "../app-connections/partner-oauth.client.js";

export const zenlistClient = partnerOAuthClient("zenlist", "Zenlist", () => config.zenlist);
