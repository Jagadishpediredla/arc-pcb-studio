import { initializeApp, getApps, getApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getAuth } from "firebase/auth";

// Client configuration (Zero database URLs - all data queries route through Arc Cloud Engine)
const firebaseConfig = {
    apiKey: "AIzaSyBS4vKVhnAD-rydg4zMjOaF_0O2jwj76J8",
    authDomain: "arc-ide-bc61e.firebaseapp.com",
    projectId: "arc-ide-bc61e",
    storageBucket: "arc-ide-bc61e.firebasestorage.app",
    messagingSenderId: "374358870768",
    appId: "1:374358870768:web:5812899ecf5c5af3c41035"
};

// Initialize Firebase (only if not already initialized)
export const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

// Export services (Client-side Auth, Firestore & Storage only)
export const db = getFirestore(app);
export const storage = getStorage(app);
export const auth = getAuth(app);
