/**
 * monacoConfig.ts — Official VS Code Dark+ Syntax Engine & Arduino Monarch Tokenizer
 *
 * Configures exact VS Code Dark+ syntax highlighting rules and Monarch tokens
 * for Arduino (.ino), C/C++ (.cpp, .c, .h, .hpp), Python, and JavaScript/TypeScript.
 */

import { Monaco, loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
// @ts-ignore
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
// @ts-ignore
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
// @ts-ignore
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
// @ts-ignore
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
// @ts-ignore
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { registerPinoutHoverProvider } from '../services/pinoutHoverProvider';
import { normalizePath } from '../utils/pathUtils';
import { getEditorLanguage } from './editorLanguage';

const configuredInstances = new WeakSet<Monaco>();
const readyLanguages = new Set(['plaintext', 'arduino', 'cpp', 'c']);
const pendingLanguages = new Map<string, Promise<void>>();

export function getEditorModelUri(path: string) {
    return monaco.Uri.file(normalizePath(path));
}

export function isEditorSyntaxReady(language: string) {
    return readyLanguages.has(language);
}

export function prepareEditorSyntax(language: string): Promise<void> {
    if (isEditorSyntaxReady(language)) return Promise.resolve();
    const pending = pendingLanguages.get(language);
    if (pending) return pending;

    const preparation = (async () => {
        if (language === 'json') {
            // Monaco's JSON service installs its tokenizer when it first sees a JSON model.
            const probe = monaco.editor.createModel('', language);
            probe.dispose();
            await import('monaco-editor/esm/vs/language/json/jsonMode.js');
        }
        // colorize waits for Monaco's lazy grammar factory without changing the theme.
        await monaco.editor.colorize('', language, { tabSize: 4 });
        readyLanguages.add(language);
    })().finally(() => pendingLanguages.delete(language));
    pendingLanguages.set(language, preparation);
    return preparation;
}

export function tokenizeEditorViewport(model: monaco.editor.ITextModel | null, lastVisibleLine = 60) {
    // The installed Monaco version keeps synchronous tokenization on the model's tokenization part.
    const tokenization = (model as (monaco.editor.ITextModel & {
        tokenization?: { forceTokenization(lineNumber: number): void };
    }) | null)?.tokenization;
    if (model && !model.isDisposed() && tokenization) {
        tokenization.forceTokenization(Math.min(model.getLineCount(), lastVisibleLine));
    }
}

// ── Local Monaco Environment (100% Offline, Zero Cloud CDN Dependency) ─────
if (typeof window !== 'undefined') {
    (window as any).MonacoEnvironment = {
        getWorker(_: any, label: string) {
            if (label === 'json') return new jsonWorker();
            if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
            if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
            if (label === 'typescript' || label === 'javascript') return new tsWorker();
            return new editorWorker();
        },
    };
}

// Bind local npm monaco instance to @monaco-editor/react loader
loader.config({ monaco });

// Ensure standard languages are always registered so tokens provider never throws for unknown language
const ensureRegistered = (id: string, extensions: string[] = [], aliases: string[] = [], mimetypes: string[] = []) => {
    try {
        if (!monaco.languages.getLanguages().some((lang: any) => lang.id === id)) {
            monaco.languages.register({ id, extensions, aliases, mimetypes });
        }
    } catch { }
};

ensureRegistered('json', ['.json', '.bowerrc', '.jshintrc', '.jscsrc', '.eslintrc', '.babelrc'], ['JSON', 'json'], ['application/json']);
ensureRegistered('arduino', ['.ino', '.pde'], ['Arduino', 'arduino', 'ino'], ['text/x-arduino', 'text/x-c++src']);
ensureRegistered('cpp', ['.cpp', '.cc', '.cxx', '.h', '.hpp'], ['C++', 'cpp'], ['text/x-c++src']);
ensureRegistered('c', ['.c'], ['C', 'c'], ['text/x-csrc']);

// Protect setTokensProvider and setMonarchTokensProvider against unknown languages
if (typeof monaco !== 'undefined' && monaco.languages) {
    const origSetTokensProvider = monaco.languages.setTokensProvider;
    if (typeof origSetTokensProvider === 'function') {
        monaco.languages.setTokensProvider = function (languageId: string, provider: any) {
            try {
                ensureRegistered(languageId);
                return origSetTokensProvider.call(monaco.languages, languageId, provider);
            } catch (e) {
                console.warn(`[Monaco] Safe fallback for setTokensProvider (${languageId}):`, e);
                return { dispose: () => {} } as any;
            }
        };
    }

    const origSetMonarch = monaco.languages.setMonarchTokensProvider;
    if (typeof origSetMonarch === 'function') {
        monaco.languages.setMonarchTokensProvider = function (languageId: string, languageDef: any) {
            try {
                ensureRegistered(languageId);
                return origSetMonarch.call(monaco.languages, languageId, languageDef);
            } catch (e) {
                console.warn(`[Monaco] Safe fallback for setMonarchTokensProvider (${languageId}):`, e);
                return { dispose: () => {} } as any;
            }
        };
    }
}

// Official VS Code Dark+ Theme Palette Definition
export const VSCODE_DARK_PLUS_THEME = {
    base: 'vs-dark' as const,
    inherit: true,
    rules: [
        // Control flow & preprocessor
        { token: 'keyword.control', foreground: 'C586C0', fontStyle: 'bold' },     // if, else, for, while, return (Pink/Purple)
        { token: 'keyword.directive', foreground: 'C586C0' },                       // #include, #define, #ifdef (Pink/Purple)
        { token: 'keyword', foreground: '569CD6' },                                 // void, static, const, class, struct (Blue)
        
        // Types & Classes
        { token: 'type', foreground: '4EC9B0' },                                    // int, char, uint8_t, String, size_t (Teal/Mint)
        { token: 'type.identifier', foreground: '4EC9B0' },
        { token: 'class', foreground: '4EC9B0', fontStyle: 'bold' },

        // Functions & Methods
        { token: 'function', foreground: 'DCDCAA' },                                // setup(), loop(), user functions (Warm Yellow)
        { token: 'function.arduino', foreground: 'DCDCAA', fontStyle: 'bold' },     // pinMode(), digitalWrite(), Serial.print()
        { token: 'method', foreground: 'DCDCAA' },

        // Constants & Macros
        { token: 'constant', foreground: '4FC1FF' },                                // HIGH, LOW, INPUT, OUTPUT, LED_BUILTIN (Cyan)
        { token: 'constant.language', foreground: '569CD6', fontStyle: 'bold' },    // true, false, NULL, nullptr

        // Strings & Characters
        { token: 'string', foreground: 'CE9178' },                                  // "Hello" (Peach Orange)
        { token: 'string.escape', foreground: 'D7BA7D' },                           // \n, \t, \r
        { token: 'character', foreground: 'CE9178' },                               // 'A'

        // Numbers
        { token: 'number', foreground: 'B5CEA8' },                                  // 13, 115200 (Soft Green)
        { token: 'number.hex', foreground: 'B5CEA8' },                              // 0xFF
        { token: 'number.binary', foreground: 'B5CEA8' },                           // 0b1010
        { token: 'number.float', foreground: 'B5CEA8' },                            // 3.14f

        // Comments
        { token: 'comment', foreground: '6A9955', fontStyle: 'italic' },            // // ... or /* ... */ (VS Code Green)
        { token: 'comment.doc', foreground: '6A9955', fontStyle: 'italic' },        // /** ... */

        // Variables & Identifiers
        { token: 'identifier', foreground: '9CDCFE' },                              // variables, fields (Light Sky Blue)
        { token: 'variable', foreground: '9CDCFE' },
        { token: 'variable.predefined', foreground: '4EC9B0' },                     // Serial, Wire, SPI

        // Operators & Delimiters
        { token: 'operator', foreground: 'D4D4D4' },                                // +, -, =, ==, !=, &&, ||
        { token: 'delimiter', foreground: 'D4D4D4' },
        { token: 'delimiter.bracket', foreground: 'FFD700' },
    ],
    colors: {
        'editor.background': '#08090C',                                            // Real Obsidian Dark
        'editor.foreground': '#E2E8F0',
        'editorCursor.foreground': '#38BDF8',                                      // Electric cyan cursor
        'editor.lineHighlightBackground': '#0F1117',
        'editorLineNumber.foreground': '#475569',
        'editorLineNumber.activeForeground': '#F8FAFC',
        'editor.selectionBackground': '#264F78',
        'editor.inactiveSelectionBackground': '#3A3D4180',
        'editor.selectionHighlightBackground': '#185B9E66',
        'editor.findMatchHighlightBackground': '#EA580C66',
        'editorIndentGuide.background': '#1E293B33',
        'editorIndentGuide.activeBackground': '#33415588',
        'editorBracketMatch.background': '#0284C722',
        'editorBracketMatch.border': '#38BDF8',
    }
};

export const MODERN_REAL_DARK_THEME = VSCODE_DARK_PLUS_THEME;

export const CODEX_DARK_THEME = {
    base: 'vs-dark' as const,
    inherit: true,
    rules: VSCODE_DARK_PLUS_THEME.rules,
    colors: {
        'editor.background': '#08090C',
        'editor.foreground': '#E4E4E7',
        'editorCursor.foreground': '#FFFFFF',
        'editor.lineHighlightBackground': '#0F1117',
        'editorLineNumber.foreground': '#52525B',
        'editorLineNumber.activeForeground': '#F4F4F5',
        'editor.selectionBackground': '#264F78',
        'editor.inactiveSelectionBackground': '#3A3D4180',
        'editor.selectionHighlightBackground': '#185B9E66',
        'editor.findMatchHighlightBackground': '#EA580C66',
        'editorIndentGuide.background': '#27272A44',
        'editorIndentGuide.activeBackground': '#3F3F4688',
        'editorBracketMatch.background': '#27272A88',
        'editorBracketMatch.border': '#71717A',
    }
};

export const ARDUINO_MONARCH_TOKENIZER: any = {
    defaultToken: '',
    tokenPostfix: '.ino',

    controlKeywords: [
        'if', 'else', 'while', 'do', 'for', 'switch', 'case', 'default',
        'return', 'break', 'continue', 'goto', 'try', 'catch', 'throw'
    ],

    directiveKeywords: [
        '#include', '#define', '#ifdef', '#ifndef', '#endif', '#if', '#elif',
        '#else', '#line', '#error', '#pragma', '#undef'
    ],

    typeKeywords: [
        'void', 'boolean', 'bool', 'char', 'unsigned', 'signed', 'byte', 'int',
        'word', 'long', 'short', 'float', 'double', 'size_t', 'String', 'string',
        'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t',
        'int8_t', 'int16_t', 'int32_t', 'int64_t',
        'auto', 'nullptr_t', 'class', 'struct', 'union', 'enum', 'typedef', 'typename'
    ],

    qualifierKeywords: [
        'static', 'volatile', 'const', 'extern', 'inline', 'virtual', 'explicit',
        'friend', 'mutable', 'register', 'public', 'private', 'protected',
        'constexpr', 'PROGMEM', 'IRAM_ATTR', 'DRAM_ATTR', 'RTC_DATA_ATTR'
    ],

    constants: [
        'HIGH', 'LOW', 'INPUT', 'OUTPUT', 'INPUT_PULLUP', 'INPUT_PULLDOWN',
        'LED_BUILTIN', 'true', 'false', 'null', 'NULL', 'nullptr',
        'HEX', 'DEC', 'OCT', 'BIN', 'MSBFIRST', 'LSBFIRST',
        'CHANGE', 'FALLING', 'RISING', 'ON', 'OFF'
    ],

    arduinoObjects: [
        'Serial', 'Serial1', 'Serial2', 'Serial3', 'SerialUSB',
        'Wire', 'Wire1', 'SPI', 'SPI1', 'EEPROM', 'SD', 'WiFi', 'BLE', 'BluetoothSerial'
    ],

    arduinoFunctions: [
        'setup', 'loop',
        'pinMode', 'digitalWrite', 'digitalRead',
        'analogReference', 'analogRead', 'analogWrite', 'analogReadResolution', 'analogWriteResolution',
        'tone', 'noTone', 'shiftOut', 'shiftIn', 'pulseIn', 'pulseInLong',
        'millis', 'micros', 'delay', 'delayMicroseconds', 'yield',
        'min', 'max', 'abs', 'constrain', 'map', 'pow', 'sqrt', 'sq',
        'sin', 'cos', 'tan', 'radians', 'degrees',
        'isAlphaNumeric', 'isAlpha', 'isAscii', 'isWhitespace', 'isControl', 'isDigit',
        'isGraph', 'isLowerCase', 'isPrintable', 'isPunct', 'isSpace', 'isUpperCase', 'isHexadecimalDigit',
        'random', 'randomSeed',
        'attachInterrupt', 'detachInterrupt', 'interrupts', 'noInterrupts',
        'begin', 'end', 'peek', 'read', 'print', 'println', 'printf', 'write', 'available', 'flush'
    ],

    operators: [
        '=', '>', '<', '!', '~', '?', ':',
        '==', '<=', '>=', '!=', '&&', '||', '++', '--',
        '+', '-', '*', '/', '&', '|', '^', '%', '<<', '>>', '>>>',
        '+=', '-=', '*=', '/=', '&=', '|=', '^=', '%=', '<<=', '>>=', '->', '.'
    ],

    symbols: /[=><!~?:&|+\-*\/\^%]+/,

    tokenizer: {
        root: [
            // Directives
            [/^\s*#\s*[a-zA-Z_]\w*/, {
                cases: {
                    '@directiveKeywords': 'keyword.directive',
                    '@default': 'keyword.directive'
                }
            }],

            // Identifiers & Keywords
            [/[a-zA-Z_]\w*/, {
                cases: {
                    '@controlKeywords': 'keyword.control',
                    '@typeKeywords': 'type',
                    '@qualifierKeywords': 'keyword',
                    '@constants': 'constant',
                    '@arduinoObjects': 'variable.predefined',
                    '@arduinoFunctions': 'function.arduino',
                    '@default': 'identifier'
                }
            }],

            // Whitespace & Comments
            { include: '@whitespace' },

            // Brackets & Delimiters
            [/[{}()\[\]]/, '@brackets'],
            [/[<>](?!@symbols)/, '@brackets'],
            [/@symbols/, {
                cases: {
                    '@operators': 'operator',
                    '@default': ''
                }
            }],

            // Numbers (Hex, Binary, Float, Decimal)
            [/0[xX][0-9a-fA-F]+[uUlL]*/, 'number.hex'],
            [/0[bB][01]+[uUlL]*/, 'number.binary'],
            [/\d*\.\d+([eE][\-+]?\d+)?[fFlL]?/, 'number.float'],
            [/\d+[uUlL]*/, 'number'],

            // Strings & Characters
            [/"([^"\\]|\\.)*$/, 'string.invalid'],
            [/"/, { token: 'string.quote', bracket: '@open', next: '@string' }],
            [/'[^\\']'/, 'character'],
            [/'/, { token: 'string.quote', bracket: '@open', next: '@char' }],
        ],

        string: [
            [/[^\\"]+/, 'string'],
            [/\\./, 'string.escape'],
            [/"/, { token: 'string.quote', bracket: '@close', next: '@pop' }]
        ],

        char: [
            [/[^\\']+/, 'character'],
            [/\\./, 'string.escape'],
            [/'/, { token: 'string.quote', bracket: '@close', next: '@pop' }]
        ],

        whitespace: [
            [/[ \t\r\n]+/, 'white'],
            [/\/\*/, 'comment.doc', '@comment'],
            [/\/\/.*$/, 'comment'],
        ],

        comment: [
            [/[^\/*]+/, 'comment.doc'],
            [/\/\*/, 'comment.doc.push'],
            ['\\*/', 'comment.doc', '@pop'],
            [/[\/*]/, 'comment.doc']
        ],
    },
};

export const ARDUINO_LANGUAGE_CONFIGURATION: any = {
    comments: {
        lineComment: '//',
        blockComment: ['/*', '*/']
    },
    brackets: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')']
    ],
    autoClosingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"' },
        { open: "'", close: "'" },
    ],
    surroundingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"' },
        { open: "'", close: "'" },
    ]
};

export const configureMonaco = (monaco: Monaco, activeBoardFQBN?: string) => {
    if (configuredInstances.has(monaco) && !activeBoardFQBN) return;
    // Register pinout hover provider
    try {
        registerPinoutHoverProvider(activeBoardFQBN);
    } catch { }
    if (configuredInstances.has(monaco)) return;

    // Register Themes (arc-dark, vs-dark, arduino-theme, modern-real-dark, codex-dark)
    monaco.editor.defineTheme('arc-dark', VSCODE_DARK_PLUS_THEME);
    monaco.editor.defineTheme('arduino-theme', VSCODE_DARK_PLUS_THEME);
    monaco.editor.defineTheme('vs-dark', VSCODE_DARK_PLUS_THEME);
    monaco.editor.defineTheme('modern-real-dark', MODERN_REAL_DARK_THEME);
    monaco.editor.defineTheme('codex-dark', CODEX_DARK_THEME);

    // 1. Register Core Languages if not present
    ensureRegistered('json', ['.json', '.bowerrc', '.jshintrc', '.jscsrc', '.eslintrc', '.babelrc'], ['JSON', 'json'], ['application/json']);
    ensureRegistered('arduino', ['.ino', '.pde'], ['Arduino', 'arduino', 'ino'], ['text/x-arduino', 'text/x-c++src']);
    ensureRegistered('cpp', ['.cpp', '.cc', '.cxx', '.h', '.hpp'], ['C++', 'cpp'], ['text/x-c++src']);
    ensureRegistered('c', ['.c'], ['C', 'c'], ['text/x-csrc']);

    // 2. Comprehensive Monarch Tokenizer for Arduino, C++, and C
    monaco.languages.setMonarchTokensProvider('arduino', ARDUINO_MONARCH_TOKENIZER);
    monaco.languages.setMonarchTokensProvider('cpp', ARDUINO_MONARCH_TOKENIZER);
    monaco.languages.setMonarchTokensProvider('c', ARDUINO_MONARCH_TOKENIZER);

    // 3. Configure bracket matching & auto-closing quotes/brackets
    monaco.languages.setLanguageConfiguration('arduino', ARDUINO_LANGUAGE_CONFIGURATION);
    monaco.languages.setLanguageConfiguration('cpp', ARDUINO_LANGUAGE_CONFIGURATION);
    monaco.languages.setLanguageConfiguration('c', ARDUINO_LANGUAGE_CONFIGURATION);

    // Register alias themes so no fallback ever defaults to uncolored text
    monaco.editor.defineTheme('dark', VSCODE_DARK_PLUS_THEME);
    monaco.editor.defineTheme('super-ai-dark', VSCODE_DARK_PLUS_THEME);

    configuredInstances.add(monaco);
};


// Pre-configure Arduino monarch tokens, syntax rules, and themes on local monaco instance immediately
if (monaco && typeof monaco.editor !== 'undefined') {
    try {
        configureMonaco(monaco as any);
    } catch (e) {
        console.warn('[MonacoConfig] Early bootstrap warning:', e);
    }
}

const MAX_MONACO_MODELS = 24;

/**
 * Prepares the same model and URI used by the source editor.
 */
export function prewarmMonacoModel(filePath: string, content: string = '', languageId?: string) {
    if (!monaco || !monaco.editor) return null;
    const lang = languageId || getEditorLanguage(filePath);
    if (['pdf', 'docx', 'xlsx', 'pptx', 'schematic', 'image', 'browser', 'datasheet', 'block_diagram'].includes(lang)) {
        return null;
    }

    try {
        const uri = getEditorModelUri(filePath);
        let model = monaco.editor.getModel(uri);

        let needsInitialTokenization = false;
        if (!model) {
            // Enforce bounded model count before creating a new model
            const existingModels = monaco.editor.getModels();
            if (existingModels.length >= MAX_MONACO_MODELS) {
                const toEvict = existingModels.filter(model => !model.isAttachedToEditor())
                    .slice(0, existingModels.length - MAX_MONACO_MODELS + 1);
                for (const oldModel of toEvict) {
                    if (oldModel && !oldModel.isDisposed()) {
                        try { oldModel.dispose(); } catch {}
                    }
                }
            }
            model = monaco.editor.createModel(content, lang, uri);
            needsInitialTokenization = true;
        } else {
            if (model.getLanguageId() !== lang) {
                monaco.editor.setModelLanguage(model, lang);
                needsInitialTokenization = true;
            }
            if (typeof content === 'string' && content.length > 0 && model.getValue() !== content) {
                model.setValue(content);
                needsInitialTokenization = true;
            }
        }

        if (needsInitialTokenization && isEditorSyntaxReady(lang)) {
            tokenizeEditorViewport(model);
        }

        return model;
    } catch (err) {
        console.warn('[MonacoConfig] prewarmMonacoModel warning:', err);
        return null;
    }
}

