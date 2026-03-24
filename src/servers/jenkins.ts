import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import axios from "axios";
import { z } from "zod";

// Configuration
const JENKINS_URL = process.env.JENKINS_URL || "";
const JENKINS_USER = process.env.JENKINS_USER || "";
const JENKINS_TOKEN = process.env.JENKINS_TOKEN || "";

if (!JENKINS_URL) throw new Error("JENKINS_URL is required");

// Axios instance with Basic Auth
const jenkinsApi = axios.create({
  baseURL: JENKINS_URL,
  auth: { username: JENKINS_USER, password: JENKINS_TOKEN },
});

// Initialize MCP Server
const server = new McpServer({
  name: "jenkins-mcp",
  version: "1.0.0",
});

// Tool 1: List Jobs
server.tool(
  "list_jenkins_jobs",
  "List all Jenkins jobs",
  {},
  async () => {
    try {
      const response = await jenkinsApi.get("/api/json?tree=jobs[name,url,color]");
      const jobs = response.data.jobs.map((job: any) => ({
        name: job.name,
        status: job.color,
        url: job.url,
      }));
      return {
        content: [{ type: "text", text: JSON.stringify(jobs, null, 2) }],
      };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }] };
    }
  }
);

// Tool 2: Trigger Build
server.tool(
  "trigger_jenkins_build",
  "Trigger a build for a specific job",
  { jobName: z.string() },
  async ({ jobName }) => {
    try {
      await jenkinsApi.post(`/job/${jobName}/build`);
      return {
        content: [{ type: "text", text: `Build triggered for ${jobName}` }],
      };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }] };
    }
  }
);

// Start Server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Jenkins MCP Server running on stdio");
}

main();