import { ToolDefinition } from '../types';
import { RUN_SCRIPT_TOOL } from './ProgrammaticSandbox';

/**
 * Master Sub-Agent Orchestration Tool (Single Consolidated Tool)
 * 
 * Unifies specialist delegation and background task lifecycle management into a single master tool,
 * preventing LLM tool confusion and reducing schema overhead:
 * - action='call': Synchronous specialist intercom (blocks until response)
 * - action='spawn': Asynchronous non-blocking background task (returns job ticket immediately)
 * - action='status': Inspect live execution status, duration, and output of a job
 * - action='list': Query all active, running, or completed background tasks
 * - action='cancel': Abort a running background task by job_id
 */
export const MANAGE_SUBAGENTS_TOOL: ToolDefinition = {
    name: 'manage_subagents',
    description:
        'Orchestrate specialist sub-agents (SHOPPEE, PICO, OFFICE), background jobs, tool discovery, and arc.* scripts.',
    parameters: {
        type: 'object',
        required: ['action'],
        properties: {
            title: {
                type: 'string',
                description: '2-5 word action label.'
            },
            action: {
                type: 'string',
                enum: ['call', 'spawn', 'get_status', 'status', 'list', 'cancel', 'await', 'search_tools', 'borrow_tool', 'run_script'],
                description:
                    "call (sync), spawn (async), get_status/status (delta poll), list, cancel, await, search_tools, borrow_tool, or run_script."
            },
            specialist: {
                type: 'string',
                enum: ['SHOPPEE', 'PICO', 'OFFICE'],
                description:
                    "Target sub-agent for call/spawn/get_status. (Hardware Debug and Knowledge are MCP servers via tool_search/external_tool_run.)"
            },
            intent: {
                type: 'string',
                enum: ['TASK', 'QUESTION', 'SHARE_INFO'],
                description: "Handoff intent (default: TASK)."
            },
            message: {
                type: 'string',
                description: "Task prompt/requirements for call/spawn."
            },
            images: {
                type: 'array',
                items: { type: 'string' },
                description: "Optional local image paths or data URIs to forward multimodally."
            },
            tool_name: {
                type: 'string',
                description: "Exact tool name for borrow_tool."
            },
            query: {
                type: 'string',
                description: "Keyword/regex query for search_tools."
            },
            compact: {
                type: 'boolean',
                description: "For search_tools: true (default) returns compact param names; false includes full schemas."
            },
            job_id: {
                type: 'string',
                description: "Job ID for get_status, status, cancel, await."
            },
            timeout_ms: {
                type: 'number',
                description: "Max await timeout ms (default 60000)."
            },
            filter: {
                type: 'string',
                enum: ['all', 'running', 'completed'],
                description: "Filter for list (default: all)."
            },
            script: {
                type: 'string',
                description: "JS/Python code for run_script using arc.* calls."
            },
            language: {
                type: 'string',
                enum: ['javascript', 'python', 'js', 'py'],
                description: "Script language for run_script (default: javascript)."
            },
            timeout_seconds: {
                type: 'integer',
                description: "Script timeout 1-60s (default 30)."
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: false,
        parallelSafe: true
    }
};

/**
 * Update Plan Tool — Structured Progress Checklist & TODO Tracker
 * 
 * Ported from OpenAI Codex:
 * Reference: codex-rs/core/src/tools/handlers/plan.rs & codex-rs/protocol/src/plan_tool.rs
 * 
 * Provides a structured way for the model to record and emit execution plans that clients
 * can render as a real-time progress checklist.
 */
export const UPDATE_PLAN_TOOL: ToolDefinition = {
    name: 'update_plan',
    description:
        'Update the multi-step execution plan and checklist, or clear existing tasks. Use this when starting a non-trivial task, completing a milestone, adapting steps, or resetting the plan. The plan is rendered in real-time in the user interface and Tasks tab.',
    parameters: {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: '2-5 word action label.'
            },
            action: {
                type: 'string',
                enum: ['update', 'clear', 'reset'],
                description: 'Optional action: "update" to record progress, or "clear" / "reset" to clear all active tasks.'
            },
            explanation: {
                type: 'string',
                description: 'Brief 1-2 sentence explanation of the plan update or current progress.'
            },
            plan: {
                type: 'array',
                description: 'Sequential plan steps with their current execution status (optional if action is "clear" or "reset").',
                items: {
                    type: 'object',
                    required: ['step', 'status'],
                    properties: {
                        step: {
                            type: 'string',
                            description: 'Clear description of the step/task.'
                        },
                        status: {
                            type: 'string',
                            enum: ['pending', 'in_progress', 'completed'],
                            description: "Current status: 'pending', 'in_progress', or 'completed'."
                        }
                    }
                }
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: false,
        parallelSafe: true
    }
};

/**
 * Universal Tool Definition for call_specialist_agent (ADK Agent-as-Tool)
 */
export const CALL_SPECIALIST_AGENT_TOOL: ToolDefinition = {
    name: 'call_specialist_agent',
    description:
        'Delegate a task or query to a specialized domain sub-agent (SHOPPEE, PICO, OFFICE). Supports both synchronous execution and non-blocking background jobs via is_async.',
    parameters: {
        type: 'object',
        required: ['specialist', 'intent', 'message'],
        properties: {
            title: {
                type: 'string',
                description: '2-5 word action label.'
            },
            specialist: {
                type: 'string',
                enum: ['SHOPPEE', 'PICO', 'OFFICE'],
                description: "Target specialist sub-agent ('SHOPPEE', 'PICO', 'OFFICE'). Note: Hardware Debug and Knowledge are MCP servers ('arc-debug', 'knowledge'), not sub-agents."
            },
            intent: {
                type: 'string',
                enum: ['TASK', 'QUESTION', 'SHARE_INFO'],
                description: 'Communication intent guiding the sub-agent persona and structure.'
            },
            message: {
                type: 'string',
                description: 'Full detailed prompt, requirements, or query for the sub-agent.'
            },
            images: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional local image file paths or data URIs to inspect visually alongside the message.'
            },
            is_async: {
                type: 'boolean',
                description: 'If true, spawns the task asynchronously as a background job and immediately returns a job ticket, letting the caller continue without hanging.'
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: false,
        parallelSafe: true
    }
};

/**
 * Universal Tool Definition for spawn_subagent_job
 */
export const SPAWN_SUBAGENT_JOB_TOOL: ToolDefinition = {
    name: 'spawn_subagent_job',
    description:
        'Spawn a specialist sub-agent (SHOPPEE, PICO, OFFICE) as a background asynchronous job. Returns a job ticket immediately so the main agent can conclude its turn without hanging.',
    parameters: {
        type: 'object',
        required: ['specialist', 'message'],
        properties: {
            specialist: {
                type: 'string',
                enum: ['SHOPPEE', 'PICO', 'OFFICE'],
                description: 'Target specialist sub-agent.'
            },
            intent: {
                type: 'string',
                enum: ['TASK', 'QUESTION', 'SHARE_INFO'],
                description: 'Communication intent guiding the sub-agent.'
            },
            message: {
                type: 'string',
                description: 'Full prompt and requirements for the sub-agent.'
            },
            images: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional local image file paths or data URIs for the sub-agent to inspect visually.'
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: true,
        parallelSafe: true
    }
};

/**
 * Universal Tool Definition for check_job_status
 */
export const CHECK_JOB_STATUS_TOOL: ToolDefinition = {
    name: 'check_job_status',
    description: 'Check token-efficient incremental delta progress (tool titles/names since last poll) and final response of a background sub-agent task by job_id or specialist.',
    parameters: {
        type: 'object',
        required: [],
        properties: {
            job_id: {
                type: 'string',
                description: 'Job ID returned when spawning the task.'
            },
            specialist: {
                type: 'string',
                enum: ['SHOPPEE', 'PICO', 'OFFICE'],
                description: 'Optional specialist name to check its latest running or completed task.'
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: false,
        parallelSafe: true
    }
};

/**
 * Universal Tool Definition for list_active_jobs
 */
export const LIST_ACTIVE_JOBS_TOOL: ToolDefinition = {
    name: 'list_active_jobs',
    description: 'List all running, completed, or pending background sub-agent tasks and system jobs.',
    parameters: {
        type: 'object',
        properties: {
            filter: {
                type: 'string',
                enum: ['all', 'running', 'completed'],
                description: 'Filter jobs by status.'
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: false,
        parallelSafe: true
    }
};

/**
 * Universal Tool Definition for cancel_job
 */
export const CANCEL_JOB_TOOL: ToolDefinition = {
    name: 'cancel_job',
    description: 'Cancel an active background sub-agent job by job ID.',
    parameters: {
        type: 'object',
        required: ['job_id'],
        properties: {
            job_id: {
                type: 'string',
                description: 'Job ID of the running task to abort.'
            }
        }
    },
    metadata: {
        category: 'WORKFLOW',
        mutating: true,
        parallelSafe: true
    }
};

/**
 * Combined list of sub-agent and background orchestration tools
 */
export const SUBAGENT_ORCHESTRATION_TOOLS: ToolDefinition[] = [
    MANAGE_SUBAGENTS_TOOL,
    CALL_SPECIALIST_AGENT_TOOL,
    SPAWN_SUBAGENT_JOB_TOOL,
    CHECK_JOB_STATUS_TOOL,
    LIST_ACTIVE_JOBS_TOOL,
    CANCEL_JOB_TOOL,
    UPDATE_PLAN_TOOL,
    RUN_SCRIPT_TOOL
];

