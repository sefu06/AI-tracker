
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const EVENTS_TABLE = process.env.EVENTS_TABLE;
const FACTORS_TABLE = process.env.FACTORS_TABLE;

const DEFAULT_GRID = Number(process.env.DEFAULT_GRID_G_PER_KWH || "200");
const DEFAULT_KWH_PER_1K_TOKENS = 0.0005;

function dayKeyFromIso(iso) {
    return (iso || new Date().toISOString()).slice(0, 10);
}

function resp(statusCode, body) {
    return {
        statusCode,
        headers: {
            "content-type": "application/json",
            "access-control-allow-origin": "*",
            "access-control-allow-headers": "content-type,x-api-key",
            "access-control-allow-methods": "POST,OPTIONS"
        },
        body: JSON.stringify(body),
    };
}

async function getModelFactor(model) {
    if (!model) return null;
    const out = await ddb.send(new GetCommand({
        TableName: FACTORS_TABLE,
        Key: { model }
    }));
    return out.Item || null;
}

export async function handler(event) {
    try {
        // Handle CORS preflight
        if (event.requestContext?.http?.method === "OPTIONS" || event.httpMethod === "OPTIONS") {
            return resp(200, { ok: true });
        }

        // Simple API key check (v1)
        const key = event.headers?.["x-api-key"] || event.headers?.["X-Api-Key"] || event.headers?.["X-API-KEY"];
        if (process.env.API_KEY && process.env.API_KEY !== "change-me") {
            if (key !== process.env.API_KEY) {
                return resp(401, { error: "Unauthorized" });
            }
        }

        const body = JSON.parse(event.body || "{}");
        const { deviceId, model, tokensIn, tokensOut, timestamp, site } = body;

        if (!deviceId) return resp(400, { error: "deviceId required" });
        if (!timestamp) return resp(400, { error: "timestamp required" });

        const tIn = Number(tokensIn || 0);
        const tOut = Number(tokensOut || 0);
        const tokens_total = Math.max(0, tIn) + Math.max(0, tOut);

        const factor = await getModelFactor(model);
        const kwh_per_1k_tokens = Number(factor?.kwh_per_1k_tokens ?? DEFAULT_KWH_PER_1K_TOKENS);
        const grid_g_per_kwh = Number(factor?.grid_g_per_kwh ?? DEFAULT_GRID);

        const energy_kwh = (tokens_total * kwh_per_1k_tokens) / 1000;
        const co2e_g = energy_kwh * grid_g_per_kwh;

        const item = {
            deviceId,
            timestamp,
            site: site || "unknown",
            model: model || "unknown",
            tokensIn: tIn,
            tokensOut: tOut,
            tokens_total,
            kwh_per_1k_tokens,
            grid_g_per_kwh,
            energy_kwh,
            co2e_g,
            dayKey: dayKeyFromIso(timestamp),
        };

        await ddb.send(new PutCommand({ TableName: EVENTS_TABLE, Item: item }));

        return resp(200, {
            dayKey: item.dayKey,
            model: item.model,
            tokens_total,
            energy_kwh,
            co2e_g,
        });
    } catch (e) {
        return resp(500, { error: e?.message || "unknown error" });
    }
}
