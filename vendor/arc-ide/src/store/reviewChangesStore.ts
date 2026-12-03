import { TurnModifiedFile } from '../components/Chat/node/ChatNodeTypes';

export interface ReviewChangesData {
    turnFiles?: TurnModifiedFile[];
    commitId?: string;
    timestamp?: number;
}

let latestReviewData: ReviewChangesData = {};
const STORAGE_KEY = 'arc:latest_review_data';

export function setLatestReviewData(data: ReviewChangesData) {
    latestReviewData = { ...data, timestamp: Date.now() };
    if (typeof sessionStorage !== 'undefined') {
        try {
            sessionStorage.setItem(STORAGE_KEY, JSON.stringify(latestReviewData));
        } catch {}
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arc-review-changes-updated', { detail: latestReviewData }));
    }
}

export function getLatestReviewData(): ReviewChangesData {
    if ((!latestReviewData.turnFiles || latestReviewData.turnFiles.length === 0) && typeof sessionStorage !== 'undefined') {
        try {
            const raw = sessionStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && (parsed.turnFiles || parsed.commitId)) {
                    latestReviewData = parsed;
                }
            }
        } catch {}
    }
    return latestReviewData;
}
