import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AzureOpenAI } from "openai";
import * as dotenv from "dotenv";
import * as readline from "readline";
import * as path from "path";

dotenv.config();

// --- 1. Configuration ---
const REQUIRED_ENV_VARS = [
  "AZURE_OPENAI_ENDPOINT",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_DEPLOYMENT",
];

for (const key of REQUIRED_ENV_VARS) {
  if (!process.env[key]) throw new Error(`Missing env var: ${key}`);
}

const azureClient = new AzureOpenAI({
  apiKey: process.env.AZURE_OPENAI_API_KEY,
  endpoint: process.env.AZURE_OPENAI_ENDPOINT,
  apiVersion: "2024-05-01-preview",
  deployment: process.env.AZURE_OPENAI_DEPLOYMENT,
});

// --- 2. Server Definitions ---
// We map a name to the command needed to start the server
const serverConfigs = {
  git: {
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-git", "--repository", process.env.GIT_REPO_PATH || "."],
  },
  jenkins: {
    // We use ts-node to run our custom server directly
    command: "npx",
    args: ["ts-node", path.resolve(__dirname, "servers/jenkins.ts")],
    env: { ...process.env }, // Pass current env to child process
  },
  sonarqube: {
    command: "npx",
    args: ["ts-node", path.resolve(__dirname, "servers/sonarqube.ts")],
    env: { ...process.env },
  },
};

// --- 3. Connection Manager ---
const connections: { name: string; client: Client; transport: StdioClientTransport }[] = [];
let allTools: any[] = [];

async function connectToServers() {
  console.log("Connecting to MCP Servers...");

  for (const [name, config] of Object.entries(serverConfigs)) {
    try {
      const transport = new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: config.env as Record<string, string>,
      });

      const client = new Client({ name: `${name}-client`, version: "1.0.0" }, { capabilities: {} });
      await client.connect(transport);

      // Fetch tools from this server
      const toolsResponse = await client.listTools();
      const tools = toolsResponse.tools.map((t: any) => ({
        type: "function" as const,
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      }));

      allTools.push(...tools);
      connections.push({ name, client, transport });
      console.log(`✅ Connected to ${name} (${tools.length} tools)`);
    } catch (err) {
      console.error(`❌ Failed to connect to ${name}:`, err);
    }
  }
  console.log("");
}

// --- 4. Tool Execution Helper ---
async function executeToolCall(toolName: string, args: any) {
  // Find which connection owns this tool. 
  // Note: For production, you might want to map tool names to connections explicitly.
  // Here we try them all or rely on the fact that tool names are usually unique.
  
  for (const conn of connections) {
    try {
      // We attempt to call the tool. If the server doesn't have it, 
      // MCP SDK usually throws an error or we check the list.
      // For simplicity, we just try to call it.
      
      // Check if this client has the tool (optional optimization)
      const toolList = await conn.client.listTools();
      if (toolList.tools.some((t: any) => t.name === toolName)) {
        return await conn.client.callTool({ name: toolName, arguments: args });
      }
    } catch (error) {
      // Ignore errors from trying the wrong client
    }
  }
  throw new Error(`No server found for tool: ${toolName}`);
}

// --- 5. Main Chat Loop ---
async function main() {
  await connectToServers();

  if (allTools.length === 0) {
    console.log("No tools loaded. Exiting.");
    return;
  }

  const messages: any[] = [
    { role: "system", content: "You are an assistant with access to Git, Jenkins, and SonarQube. Use the provided tools to answer questions about code, builds, or quality." },
  ];

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q: string) => new Promise<string>((res) => rl.question(q, res));

  while (true) {
    const input = await ask("You: ");
    if (input.toLowerCase() === "exit") break;

    messages.push({ role: "user", content: input });

    // Call Azure
    let response = await azureClient.chat.completions.create({
      model: process.env.AZURE_OPENAI_DEPLOYMENT!,
      messages,
      tools: allTools,
    });

    // Agentic Loop
    while (response.choices[0].finish_reason === "tool_calls") {
      const msg = response.choices[0].message;
      messages.push(msg);

      for (const toolCall of msg.tool_calls!) {
        const args = JSON.parse(toolCall.function.arguments);
        console.log(`⚙️  Calling ${toolCall.function.name}...`);

        try {
          const result = await executeToolCall(toolCall.function.name, args);
          const content = (result.content as any[]).map((c: any) => c.text).join("\n");
          messages.push({ role: "tool", tool_call_id: toolCall.id, content });
        } catch (e: any) {
          messages.push({ role: "tool", tool_call_id: toolCall.id, content: `Error: ${e.message}` });
        }
      }

      // Send tool results back to Azure
      response = await azureClient.chat.completions.create({
        model: process.env.AZURE_OPENAI_DEPLOYMENT!,
        messages,
        tools: allTools,
      });
    }

    // Print final response
    const text = response.choices[0].message.content;
    console.log(`\nAssistant: ${text}\n`);
    messages.push({ role: "assistant", content: text });
  }

  // Cleanup
  for (const conn of connections) await conn.client.close();
  rl.close();
}

main();