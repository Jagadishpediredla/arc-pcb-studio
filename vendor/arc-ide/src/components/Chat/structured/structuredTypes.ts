export interface StructuredResponseProps {
    content: string;
    isStreaming?: boolean;
    onApplyCode?: (code: string, language: string) => void;
    hideSummary?: boolean;
}

export interface Section {
    id: string;
    title: string;
    body: string[];
    level: 1 | 2 | 3;
    isSummary: boolean;
}
