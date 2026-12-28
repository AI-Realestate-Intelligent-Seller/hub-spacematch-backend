// Canva for agents. The agent turns Canva on in Settings › App connections, approves the Hub on Canva's page and
// comes back connected. Off ("not set up") until CANVA_CLIENT_ID / CANVA_CLIENT_SECRET are set. Nothing reads
// their designs yet: canvaAccessToken is for the features that will.
import { oauthConnection } from "../app-connections/app-connection.oauth.js";
import { canvaClient } from "./canva.client.js";

const flow = oauthConnection(canvaClient);

export const { status, connectUrl, handleCallback, disconnect } = flow;
export const canvaAccessToken = flow.accessTokenFor;
