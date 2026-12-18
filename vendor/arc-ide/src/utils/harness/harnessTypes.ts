export interface HarnessToolInfo {
    name: string;
    description: string;
    parameters: any;
    category?: string;
}

export interface HarnessToolsResult {
    status: 'success' | 'error';
    total_tools: number;
    active_mode: string;
    tool_names: string[];
    tools: HarnessToolInfo[];
    timestamp: number;
    error?: string;
}

export interface HarnessChatInputOptions {
    userInput: string;
    newChat?: boolean;
    timeoutSec?: number;
    target?: 'main' | 'shoppee' | 'pico' | 'office';
}

export interface HarnessChatResult {
    status: 'completed' | 'timeout' | 'error';
    session_id?: string;
    project_path?: string;
    storage_file?: string;
    user_input: string;
    turn_slice?: {
        start_index: number;
        end_index: number;
        total_messages: number;
    };
    total_tool_calls: number;
    tool_calls: Array<{
        name: string;
        args: any;
        output?: string;
        isError?: boolean;
        duration_ms?: number;
    }>;
    model_response: string;
    duration_ms: number;
    error?: string;
    error_type?: 'NONE' | 'LLM_API_ERROR' | 'TOOL_EXECUTION_ERROR' | 'TIMEOUT_ERROR';
    is_llm_error?: boolean;
    is_tool_error?: boolean;
    usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        cached_tokens: number;
        total_tokens: number;
    };
}
