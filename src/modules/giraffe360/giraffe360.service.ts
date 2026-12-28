// Giraffe360 for agents. The agent turns Giraffe360 on in Settings › App connections, approves the Hub on Giraffe360's page
// and comes back connected. Off ("not set up") until the partner credentials are set (GIRAFFE360_* settings). Nothing
// reads Giraffe360 yet: giraffe360AccessToken is for the features that will.
import { oauthConnection } from "../app-connections/app-connection.oauth.js";
import { giraffe360Client } from "./giraffe360.client.js";

const flow = oauthConnection(giraffe360Client);

export const { status, connectUrl, handleCallback, disconnect } = flow;
export const giraffe360AccessToken = flow.accessTokenFor;
