// Giraffe360 (listing photos, 3D tours and floor plans): partner OAuth. Giraffe360 has no public API yet, so every address comes from settings
// (GIRAFFE360_AUTH_URL, GIRAFFE360_TOKEN_URL, optional GIRAFFE360_API_URL + GIRAFFE360_PROFILE_PATH and GIRAFFE360_REVOKE_URL) together with
// the partner client id and secret. Until those are set the connection shows as not set up.
import { config } from "../../config/index.js";
import { partnerOAuthClient } from "../app-connections/partner-oauth.client.js";

export const giraffe360Client = partnerOAuthClient("giraffe360", "Giraffe360", () => config.giraffe360);
