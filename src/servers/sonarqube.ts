import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import axios from "axios";
import { z } from "zod";

const SONAR_URL = process.env.SONARQUBE_URL || "";
const SONAR_TOKEN = process.env.SONARQUBE_TOKEN || "";

if (!SONAR_URL) throw new Error("SONARQUBE_URL is required");

const sonarApi = axios.create({
  baseURL: SONAR_URL,
  auth: { username: SONAR_TOKEN, password: "" }, // SonarQube uses token as username
});

const server = new McpServer({
  name: "sonarqube-mcp",
  version: "1.0.0",
});

// Tool: Get Project Metrics
server.tool(
  "get_sonar_metrics",
  "Get quality metrics for a SonarQube project",
  { projectKey: z.string() },
  async ({ projectKey }) => {
    try {
      const res = await sonarApi.get("/api/measures/component", {
        params: {
          component: projectKey,
          metricKeys: "bugs,vulnerabilities,code_smells,coverage",
        },
      });

      const measures = res.data.component.measures.reduce((acc: any, m: any) => {
        acc[m.metric] = m.value;
        return acc;
      }, {});

      return {
        content: [{ type: "text", text: JSON.stringify(measures, null, 2) }],
      };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }] };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("SonarQube MCP Server running on stdio");
}

main();