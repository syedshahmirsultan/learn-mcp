import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const GetTimeInput = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA time zone name, such as \"Asia/Karachi\" or \"America/New_York\". Leave it out to get UTC.",
    ),
});

const GetTimeOutput = z.object({
  timezone: z.string().describe("The IANA time zone the time is shown in."),
  localTime: z.string().describe("The current date and time in that zone, as YYYY-MM-DD HH:mm:ss."),
  utcOffset: z.string().describe("The zone's offset from UTC right now, for example \"GMT+5\"."),
  isoUtc: z.string().describe("The same instant in ISO 8601 UTC format."),
});

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time, in UTC or in a given IANA time zone. Use this when the user asks what time or date it is somewhere.",
      inputSchema: GetTimeInput,
      outputSchema: GetTimeOutput,
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone = "UTC" }) => {
      // Read the clock inside the handler, never at module level, so every
      // call gets the time of that call.
      const now = new Date();

      let parts: Intl.DateTimeFormatPart[];
      try {
        parts = new Intl.DateTimeFormat("en-CA", {
          timeZone: timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hourCycle: "h23",
          timeZoneName: "shortOffset",
        }).formatToParts(now);
      } catch {
        // Intl throws a RangeError for an unknown zone. Return an error the
        // model can recover from instead of an opaque failure.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${timezone}" is not a valid IANA time zone. Use a name like "Asia/Karachi", "Europe/London" or "UTC".`,
            },
          ],
        };
      }

      const part = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((p) => p.type === type)?.value ?? "";
      const output = {
        timezone,
        localTime: `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`,
        utcOffset: part("timeZoneName"),
        isoUtc: now.toISOString(),
      };

      return {
        content: [
          {
            type: "text",
            text: `It is ${output.localTime} in ${output.timezone} (${output.utcOffset}).`,
          },
        ],
        structuredContent: output,
      };
    },
  );
}
