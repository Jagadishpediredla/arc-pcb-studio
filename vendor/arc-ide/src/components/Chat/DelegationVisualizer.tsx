import React from 'react';
import { AgentStep } from '../../types';
import PipelineVisualizer from './PipelineVisualizer';

interface DelegationVisualizerProps {
    step: AgentStep;
    isStreaming?: boolean;
}

/**
 * DelegationVisualizer
 * High-Z version: Wrap universal PipelineVisualizer for agent-to-agent talk.
 */
const DelegationVisualizer: React.FC<DelegationVisualizerProps> = ({ step, isStreaming }) => {
    const toolName = step.tool || '';
    const subAgentName = toolName.includes('data_agent') ? 'Data Agent' : 'Knowledge Agent';

    return (
        <PipelineVisualizer
            source={{ icon: 'robot_2', label: 'Arc Agent' }}
            target={{ 
                icon: 'robot_2', 
                label: subAgentName,
                successIcon: 'check_circle',
                failureIcon: 'error'
            }}
            status={step.status as any}
            isStreaming={isStreaming}
            centerLabels={{
                running: isStreaming ? 'Fetching' : 'Running'
            }}
        />
    );
};

export default DelegationVisualizer;
