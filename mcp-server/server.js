
const readline = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');
const { ConflictError, ForbiddenError, NotFoundError, ValidationError } = require('../src/errors');

const lectures = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'lectures.json'), 'utf8')
);


// The launcher authenticates the user before dedicating a stdio process to them.
const boundUser = process.env?.MCP_STDIO_USER_ID;
const boundUserId = typeof boundUser === 'string' && /^[1-9]\d*$/.test(boundUser)
  ? Number(boundUser)
  : NaN;

const SUPPORTED_PROTOCOL_VERSION = '2025-11-25';

const SERVER_INFO = {
  name: 'lectures',
  version: '0.1.0',
};

function send(response) {
  process.stdout.write(JSON.stringify(response) + '\n');
}


const tokenField = { type: 'string', minLength: 1, maxLength: 4096 };
const groupIdField = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };

function projectInput(properties = {}, required = []) {
  if (boundUser !== undefined) return { type: 'object', properties, required };
  return {
    type: 'object',
    properties: { token: tokenField, ...properties },
    required: ['token', ...required],
  };
}

function getTools() {
  return [
    {
      name: 'find_lecture',
      description: 'Retrieves information about course content from locally stored data.',
      inputSchema: {
        type: 'object',
        properties: {
          number: {
            type: 'integer',
            description: 'Lecture number from 1 to 10.',
          },
        },
        required: ['number'],
      },
    },
    {
      name: 'count_lectures',
      description: 'Count all available lectures. Use this to check how many lectures exist. Returns the total number of lectures.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'list_groups',
      description: 'Lists StudySync study groups for the authenticated MCP user.',
      inputSchema: projectInput(),
    },
    {
      name: 'join_group',
      description: 'Joins an open study group for the authenticated MCP user.',
      inputSchema: projectInput({ groupId: groupIdField }, ['groupId']),
    },
    {
      name: 'list_sessions',
      description: 'Lists upcoming sessions for the authenticated MCP user when they own or belong to the group.',
      inputSchema: projectInput({ groupId: groupIdField }, ['groupId']),
    },
    {
      name: 'schedule_session',
      description: 'Schedules a session for the authenticated MCP user who owns the group.',
      inputSchema: projectInput({
        groupId: groupIdField,
        title: { type: 'string', minLength: 1, maxLength: 160 },
        startsAt: { type: 'string', minLength: 1, maxLength: 64 },
        endsAt: { type: 'string', minLength: 1, maxLength: 64 },
        location: { type: 'string', maxLength: 255 },
      }, ['groupId', 'title', 'startsAt', 'endsAt']),
    },
  ];
}



const projectToolNames = new Set(['list_groups', 'join_group', 'list_sessions', 'schedule_session']);
const tools = getTools();
const toolInputs = new Map(tools.map((tool) => [tool.name, tool.inputSchema]));

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validToolInput(schema, args) {
  if (!isObject(args)) return false;
  for (const [field, rules] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(args, field)) {
      // Preserve the existing unauthorized tool result for missing credentials.
      if (field !== 'token' && schema.required?.includes(field)) return false;
      continue;
    }
    const value = args[field];
    if (rules.type === 'integer') {
      if (!Number.isSafeInteger(value) || value < rules.minimum || value > rules.maximum) return false;
    } else if (typeof value !== 'string'
      || value.trim().length < (rules.minLength ?? 0) || value.length > rules.maxLength) {
      return false;
    }
  }
  return true;
}

function toolResponse(id, text, isError = false) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text }],
      isError,
    },
  };
}


function projectToolError(id, error) {
  if (error instanceof ConflictError || error instanceof ForbiddenError
    || error instanceof NotFoundError || error instanceof ValidationError) {
    return toolResponse(id, error.message, true);
  }
  console.error('StudySync MCP tool failed.');
  return toolResponse(id, 'Unable to complete the StudySync request.', true);
}


function rpcError(id, code, message) {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
    },
  };
}



function resolveUserId(token) {
  if (boundUser !== undefined) return Number.isSafeInteger(boundUserId) ? boundUserId : null;

  if (!token || typeof token !== 'string') return null;
  const mappings = process.env.MCP_TOKENS || '';
  for (const mapping of mappings.split(',')) {
    const separator = mapping.lastIndexOf(':');
    if (separator < 1) continue;
    if (mapping.slice(0, separator) === token) {
      const userId = Number(mapping.slice(separator + 1));
      if (Number.isSafeInteger(userId) && userId > 0) return userId;
    }
  }
  const singleToken = process.env.MCP_TOKEN || '';
  const singleUser = Number(process.env.MCP_USER_ID || 0);
  if (singleToken && singleToken === token && Number.isSafeInteger(singleUser) && singleUser > 0) return singleUser;
  return null;
}

async function callTool(id, name, args = {}) {
  const schema = toolInputs.get(name);
  if (!schema) return rpcError(id, -32602, 'Unknown tool.');
  if (!validToolInput(schema, args)) return rpcError(id, -32602, 'Invalid tool arguments.');

  let userId;
  if (projectToolNames.has(name)) {
    if (boundUser !== undefined && Number.isSafeInteger(boundUserId) && Object.hasOwn(args, 'token')) {
      return rpcError(id, -32602, 'Process-bound MCP tools do not accept a token argument.');
    }
    userId = resolveUserId(args.token);
    if (!userId) return toolResponse(id, 'Unauthorized: authenticated MCP identity required.', true);
  }

  switch (name) {
    case 'find_lecture': {
      const lecture = lectures.find(
        (item) => item.number === args.number
      );

      if (!lecture) {
        return toolResponse(
          id,
          `Lecture ${args.number} was not found.`,
          true
        );
      }

      const text = `Lecture ${lecture.number}: ${lecture.title}. Topics: ${lecture.topics}`;

      return toolResponse(id, text);
    }

    case 'count_lectures': {
      return toolResponse(
        id,
        `Total lectures: ${lectures.length}`
      );
    }

    case 'list_groups': {
      try {
        const groupsService = require('../src/services/groups');
        const groups = await groupsService.getUserGroups(userId);
        return toolResponse(id, JSON.stringify(groups));
      } catch (error) {
        return projectToolError(id, error);
      }
    }

    case 'join_group': {
      try {
        const groupsService = require('../src/services/groups');
        const membership = await groupsService.joinGroup(userId, args.groupId);
        return toolResponse(id, JSON.stringify(membership));
      } catch (error) {
        return projectToolError(id, error);
      }
    }

    case 'list_sessions': {
      try {
        const sessionsService = require('../src/services/sessions');
        const sessions = await sessionsService.getUpcomingSessions(userId, args.groupId);
        return toolResponse(id, JSON.stringify(sessions));
      } catch (error) {
        return projectToolError(id, error);
      }
    }

    case 'schedule_session': {
      try {
        const sessionsService = require('../src/services/sessions');
        const session = await sessionsService.scheduleSession(userId, args.groupId, {
          title: args.title,
          location: args.location,
          startsAt: args.startsAt,
          endsAt: args.endsAt,
        });
        return toolResponse(id, JSON.stringify(session));
      } catch (error) {
        return projectToolError(id, error);
      }
    }

  }
}



async function handle(message) {
  switch (message.method) {
    case 'initialize': {
      const requestedVersion = message.params?.protocolVersion;
      if (typeof requestedVersion !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(requestedVersion)) {
        return rpcError(message.id, -32602, 'A valid protocolVersion is required.');
      }
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: SUPPORTED_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };

    }

    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          tools,
        },
      };

    case 'tools/call':
      if (!isObject(message.params) || typeof message.params.name !== 'string') {
        return rpcError(message.id, -32602, 'Invalid tool call parameters.');
      }
      return callTool(message.id, message.params.name, message.params.arguments);

    case 'notifications/initialized':
      return null;


    default:
    if (message.id !== undefined) {
        return rpcError(
        message.id,
        -32601,
        'Unknown method.'
        );
    }

    return null;

  }
}


const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', async (line) => {
  try {
    const message = JSON.parse(line);
    const response = await handle(message);

    if (response !== null) {
      send(response);
    }
  } catch {
    console.error('Unable to process MCP message.');
  }
});
