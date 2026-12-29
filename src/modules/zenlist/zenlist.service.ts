// Zenlist for agents. The agent turns Zenlist on in Settings › App connections, approves the Hub on Zenlist's page
// and comes back connected. Off ("not set up") until the partner credentials are set (ZENLIST_* settings). Nothing
// reads Zenlist yet: zenlistAccessToken is for the features that will.
import { oauthConnection } from "../app-connections/app-connection.oauth.js";
import { zenlistClient } from "./zenlist.client.js";

const flow = oauthConnection(zenlistClient);

export const { status, connectUrl, handleCallback, disconnect } = flow;
export const zenlistAccessToken = flow.accessTokenFor;
