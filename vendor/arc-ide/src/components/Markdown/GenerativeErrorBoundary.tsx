/**
 * GenerativeErrorBoundary.tsx — React Error Boundary for Generative UI Components
 *
 * Catches runtime exceptions thrown during chart, diagram, or widget rendering,
 * prevents the entire chat interface from crashing, and automatically dispatches
 * the error details to the auto-heal pipeline.
 */

import React, { Component, ErrorInfo, ReactNode } from 'react';
import { GenerativeUiFallback } from './GenerativeUiFallback';
import { dispatchAutoHealRender } from '../../utils/generativeUiHealing';

interface Props {
    children: ReactNode;
    type: string;
    rawSnippet: string;
    title?: string;
    icon?: string;
    className?: string;
    onTag?: () => void;
}

interface State {
    hasError: boolean;
    error: string | null;
}

export class GenerativeErrorBoundary extends Component<Props, State> {
    constructor(props: Props) {
        super(props);
        this.state = { hasError: false, error: null };
    }

    static getDerivedStateFromError(error: Error): State {
        return {
            hasError: true,
            error: error?.message || 'Component failed to render.',
        };
    }

    componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        console.error(`[GenerativeUI Error Boundary - ${this.props.type}]`, error, errorInfo);
        dispatchAutoHealRender({
            type: this.props.type,
            error: error?.message || 'Component rendering runtime exception',
            rawSnippet: this.props.rawSnippet,
        });
    }

    componentDidUpdate(prevProps: Props) {
        if (prevProps.rawSnippet !== this.props.rawSnippet && this.state.hasError) {
            this.setState({ hasError: false, error: null });
        }
    }

    handleRetry = () => {
        this.setState({ hasError: false, error: null });
    };

    render() {
        if (this.state.hasError && this.state.error) {
            return (
                <GenerativeUiFallback
                    type={this.props.type}
                    title={this.props.title || `${this.props.type} Render Exception`}
                    icon={this.props.icon || 'warning'}
                    error={this.state.error}
                    rawSnippet={this.props.rawSnippet}
                    className={this.props.className}
                    onRetry={this.handleRetry}
                    onTag={this.props.onTag}
                />
            );
        }
        return this.props.children;
    }
}

export default GenerativeErrorBoundary;
