import { Hono } from "hono";
import { createClient, Tagged, Annotation } from "golem-base-sdk";
import * as dotenv from "dotenv";

// Load environment variables
dotenv.config();

const app = new Hono();

interface DiceThrow {
  dice: number[];
  sum: number;
  timestamp: number;
  id?: string;
  entityKey?: string; // Add entityKey for GolemDB entity reference
}

// GolemDB client setup with correct parameters
// chainId for Kaolin chain
const CHAIN_ID = 60138453025;
let client: any = null;

// Initialize client
async function initClient() {
  if (!client) {
    // Convert private key string to Uint8Array and wrap in Tagged type
    const privateKeyHex = process.env.PRIVATE_KEY!;
    const privateKeyBytes = new Uint8Array(Buffer.from(privateKeyHex, "hex"));
    const accountData = new Tagged("privatekey" as const, privateKeyBytes);

    client = await createClient(
      CHAIN_ID,
      accountData,
      process.env.GOLEM_DB_RPC!,
      process.env.GOLEM_DB_WSS!
    );
  }
  return client;
}

// Function to get all throws for a player using entity queries
async function getPlayerThrows(playerId: string): Promise<DiceThrow[]> {
  try {
    const client = await initClient();

    // Query entities by single annotation (GolemDB doesn't support AND)
    // Try querying by player annotation only
    const query = `player="${playerId}"`;
    const entities = await client.queryEntities(query);

    // Decode and parse each entity's data
    const throws: DiceThrow[] = [];
    const decoder = new TextDecoder();

    for (const entity of entities) {
      try {
        const throwData = JSON.parse(decoder.decode(entity.storageValue));
        throws.push({
          ...throwData,
          entityKey: entity.entityKey, // Store entity key for potential deletion
        });
      } catch (error) {
        console.error("Error parsing entity data:", error);
      }
    }

    // Sort by timestamp descending and return only the latest 10
    return throws.sort((a, b) => b.timestamp - a.timestamp).slice(0, 10);
  } catch (error) {
    console.error("Error getting player throws:", error);
    return [];
  }
}

// Function to add a new throw and cleanup old ones
async function addThrow(playerId: string, diceThrow: DiceThrow): Promise<void> {
  try {
    const client = await initClient();

    // Get current throws to check if we need to delete old ones
    const currentThrows = await getPlayerThrows(playerId);

    // Create entity data
    const throwId =
      Date.now().toString() + Math.random().toString(36).substr(2, 9);
    diceThrow.id = throwId;

    const encoder = new TextEncoder();
    const entityData = encoder.encode(JSON.stringify(diceThrow));

    // Create annotations
    const stringAnnotations = [
      new Annotation("projectId", "golem-db-workshop"),
      new Annotation("player", playerId),
      new Annotation("throwId", throwId),
    ];

    const numericAnnotations = [
      new Annotation("timestamp", diceThrow.timestamp),
      new Annotation("sum", diceThrow.sum),
    ];

    // Create the entity
    const createData = {
      data: entityData,
      btl: 1000, // Blocks to live - adjust as needed
      stringAnnotations,
      numericAnnotations,
    };

    await client.createEntities([createData]);

    // If we have 10 or more throws, delete the oldest ones
    if (currentThrows.length >= 10) {
      const throwsToDelete = currentThrows
        .sort((a, b) => a.timestamp - b.timestamp) // Sort by timestamp ascending (oldest first)
        .slice(0, currentThrows.length - 9) // Keep only the entities to delete (to maintain 10 total)
        .map((t) => t.entityKey)
        .filter((key) => key); // Filter out any undefined keys

      if (throwsToDelete.length > 0) {
        await client.deleteEntities(throwsToDelete);
      }
    }
  } catch (error) {
    console.error("Error adding throw:", error);
    throw error;
  }
}

app.get("/", (c) => {
  return c.text("Hello on Golem DB Workshop!");
});

app.get("/api/v1/me", (c) => {
  return c.json(process.env.PLAYER_NAME || "default");
});

app.get("/api/v1/throws", async (c) => {
  try {
    const playerId = process.env.PLAYER_NAME || "default";
    const throws = await getPlayerThrows(playerId);
    return c.json(throws);
  } catch (error) {
    console.error("Error fetching throws:", error);
    return c.json({ error: "Failed to fetch throws" }, 500);
  }
});

app.post("/api/v1/throws", async (c) => {
  try {
    const playerId = process.env.PLAYER_NAME || "default";
    const roll = Array.from(
      { length: 5 },
      () => Math.floor(Math.random() * 6) + 1
    );
    const sum = roll.reduce((a, b) => a + b, 0);
    const timestamp = Date.now();

    const diceThrow: DiceThrow = {
      dice: roll,
      sum: sum,
      timestamp: timestamp,
    };

    // Save to GolemDB as entity with annotations
    await addThrow(playerId, diceThrow);

    return c.json(diceThrow);
  } catch (error) {
    console.error("Error creating throw:", error);
    return c.json({ error: "Failed to create throw" }, 500);
  }
});

// Start the server
console.log("Server starting on port 8000...");

// For Node.js environments, we need to use a server adapter
import { serve } from "@hono/node-server";

serve({
  fetch: app.fetch,
  port: 8000,
});
