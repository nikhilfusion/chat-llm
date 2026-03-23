import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AzureOpenAI } from "openai";
import * as dotenv from "dotenv";
import * as readline from "readline";

dotenv.config();

console.log("Starting GitHub MCP Azure OpenAI Agent...", process.env);

// 1. Configuration Validation
const REQUIRED_ENV_VARS = [
  "AZURE_OPENAI_ENDPOINT",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_DEPLOYMENT",
  "GITHUB_TOKEN",
];

for (const key of REQUIRED_ENV_VARS) {
  if (!process.env[key]) {
    throw new Error(`Missing environment variable: ${key}`);
  }
}

// 2. Initialize Azure OpenAI Client (using standard 'openai' library)
const azureClient = new AzureOpenAI({
  apiKey: process.env.AZURE_OPENAI_API_KEY,
  endpoint: process.env.AZURE_OPENAI_ENDPOINT,
  apiVersion: "2024-02-15-preview", // Use a stable API version
  deployment: process.env.AZURE_OPENAI_DEPLOYMENT,
});

console.log("Azure OpenAI Client initialized with endpoint:", process.env);

const deploymentId = process.env.AZURE_OPENAI_DEPLOYMENT!;

// 3. Initialize MCP Client
// We extract the token to satisfy TypeScript strict null checks
const githubToken = process.env.GITHUB_TOKEN as string;
console.log("Initializing GitHub MCP Client with provided token...", process.env);

const mcpTransport = new StdioClientTransport({
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-github"],
  env: {
    ...process.env,
    GITHUB_TOKEN: githubToken, 
  },
});

const mcpClient = new Client(
  { name: "github-mcp-azure-client", version: "1.0.0" },
  { capabilities: {} } // Simplified capabilities
);

// Helper: Convert MCP Tool Schema to OpenAI Function Definition
function mcpToOpenAiTool(mcpTool: any) {
  return {
    type: "function" as const,
    function: {
      name: mcpTool.name,
      description: mcpTool.description,
      parameters: mcpTool.inputSchema,
    },
  };
}

async function main() {
  console.log("Connecting to GitHub MCP Server...");
  await mcpClient.connect(mcpTransport);
  console.log("Connected!");

  // 4. Fetch available tools from GitHub MCP
  const toolsList = await mcpClient.listTools();
  const openAiTools = toolsList.tools.map(mcpToOpenAiTool);
  
  console.log(`Loaded ${openAiTools.length} GitHub tools.`);
  console.log("Chat ready. Type 'exit' to quit.\n");

  // Conversation History
  const messages: any[] = [
    {
      role: "system",
      content: "You are a helpful assistant that can interact with GitHub using the provided tools.",
    },
  ];

  // CLI Interface
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const askQuestion = (query: string): Promise<string> => {
    return new Promise((resolve) => rl.question(query, resolve));
  };

  while (true) {
    const userInput = await askQuestion("You: ");
    if (userInput.toLowerCase() === "exit") {
      rl.close();
      break;
    }

    messages.push({ role: "user", content: userInput });

    // 5. Send request to Azure OpenAI
    let response = await azureClient.chat.completions.create({
      messages: messages,
      model: deploymentId,
      tools: openAiTools,
    });

    let choice = response.choices[0];

    // 6. Agentic Loop: Handle Tool Calls
    while (choice.finish_reason === "tool_calls" && choice.message?.tool_calls) {
      console.log("Assistant is using a tool...");
      
      // Add the assistant's request to history
      messages.push(choice.message);

      for (const toolCall of choice.message.tool_calls) {
        const toolName = (toolCall as any).function.name;
        // OpenAI v4 SDK returns arguments as a string, need to parse it
        const toolArgs = JSON.parse((toolCall as any).function.arguments);

        console.log(` -> Calling Tool: ${toolName}`);
        
        try {
          // 7. Execute Tool via MCP
          const toolResult = await mcpClient.callTool({
            name: toolName,
            arguments: toolArgs,
          });

          // Fix: Cast content to any[] to handle 'unknown' type strictly
          const content = toolResult.content as any[];
          
          const resultContent = content
            .map((c: any) => (c.type === "text" ? c.text : JSON.stringify(c)))
            .join("\n");

          // Add tool result to history
          messages.push({
            role: "tool",
            content: resultContent,
            tool_call_id: toolCall.id, // Note: openAI SDK uses snake_case here for the object property in responses, but camelCase in construction usually. 
          });
        } catch (error: any) {
          console.error(`Error calling tool ${toolName}:`, error);
          messages.push({
            role: "tool",
            content: `Error executing tool: ${error.message}`,
            tool_call_id: toolCall.id,
          });
        }
      }

      // 8. Send updated history back to Azure
      response = await azureClient.chat.completions.create({
        messages: messages,
        model: deploymentId,
        tools: openAiTools,
      });
      choice = response.choices[0];
    }

    // Print final text response
    const finalContent = choice.message?.content;
    if (finalContent) {
      console.log(`\nAssistant: ${finalContent}\n`);
      messages.push({ role: "assistant", content: finalContent });
    }
  }

  await mcpClient.close();
}

main().catch((err) => {
  console.error("Fatal Error:", err);
  process.exit(1);
});