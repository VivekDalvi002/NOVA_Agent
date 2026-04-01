import axios from "axios"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Read college info ONCE at startup
let collegeInfo = ""
try {
    const raw = fs.readFileSync(path.join(__dirname, "aec.md"), "utf-8")
    collegeInfo = raw.length > 4000 ? raw.substring(0, 4000) + "\n...(truncated)" : raw
} catch {
    console.warn("aec.md not found, proceeding without college info")
}

// ── Load all available Groq API keys ─────────────────────────────────────────
const getApiKeys = () => {
    const keys = []
    if (process.env.GROQ_API_KEY) keys.push(process.env.GROQ_API_KEY)
    let i = 1
    while (process.env[`GROQ_API_KEY_${i}`]) {
        const k = process.env[`GROQ_API_KEY_${i}`]
        if (!keys.includes(k)) keys.push(k)
        i++
    }
    return keys
}

const MODELS = [
    "llama-3.3-70b-versatile",
    "llama-3.1-8b-instant",
]

export class GroqRateLimitError extends Error {
    constructor() { super("All Groq API keys and models are rate-limited"); this.isGroqRateLimit = true }
}

const callGroq = async (apiKey, model, systemPrompt, command) => {
    const result = await axios.post(
        "https://api.groq.com/openai/v1/chat/completions",
        {
            model,
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: command }
            ],
            temperature: 0.5,
            max_tokens: 300
        },
        {
            headers: {
                "Authorization": `Bearer ${apiKey}`,
                "Content-Type": "application/json"
            },
            timeout: 20000
        }
    )
    const text = result.data?.choices?.[0]?.message?.content
    if (!text) throw new Error("Empty response from Groq")
    return text
}

const groqResponse = async (command, assistantName, userName, userNotes = [], lang = 'en-IN') => {
    const apiKeys = getApiKeys()
    if (apiKeys.length === 0) throw new Error("No GROQ_API_KEY(s) set in .env")

    // Build a notes summary for recall context
    let notesContext = ""
    if (userNotes.length > 0) {
        notesContext = "\n\nUSER'S SAVED NOTES (use these to answer recall questions):\n" +
            userNotes.map(n => `- ${n.key}: ${n.value}`).join("\n")
    }

    // Map lang code → human-readable name for the AI
    const LANG_NAMES = {
        'en-US': 'English', 'en-IN': 'English', 'en-GB': 'English',
        'hi-IN': 'Hindi', 'mr-IN': 'Marathi', 'es-ES': 'Spanish',
        'fr-FR': 'French', 'de-DE': 'German', 'ja-JP': 'Japanese',
    }
    const responseLang = LANG_NAMES[lang] || 'English'
    const langInstruction = responseLang === 'English'
        ? ''
        : `\n\n⚠️ CRITICAL: The user speaks ${responseLang}. You MUST write the "response" field entirely in ${responseLang}. Do not use English in the response field. Only JSON keys stay in English.`

    const systemPrompt = `You are a voice assistant named ${assistantName} created by ${userName}.

Respond ONLY with a raw JSON object (no markdown, no backticks):
{
  "type": "<type>",
  "userInput": "<original user input, minus assistant name>",
  "response": "<short spoken reply, 1-2 sentences max>",
  "noteKey": "<only for note-save>",
  "noteValue": "<only for note-save>",
  "voiceGender": "<only for voice-change: male or female>",
  "timerSeconds": <only for timer-start: number of seconds>,
  "todoItem": "<only for todo-add: the task text>",
  "url": "<only for open-url: full URL like https://netflix.com>"
}

Supported types:
- "general": factual questions, math, trivia, fun facts, riddles, jokes — answer directly in "response". Compute math yourself.
- "google-search": user wants to search Google
- "youtube-search" / "youtube-play": user wants YouTube
- "get-time" / "get-date" / "get-day" / "get-month": time/date queries
- "calculator-open" / "instagram-open" / "facebook-open" / "weather-show": open apps
- "translator": user wants to translate text. Put the translation in "response".
- "note-save": "remember X is Y" — extract noteKey + noteValue. Confirm in response.
- "note-recall": "what is my X?" — look in SAVED NOTES, respond with value.
- "reminder-set": set a reminder. Include reminderMs in response.
- "voice-change": "change to female/male voice" — include voiceGender field.
- "timer-start": "set timer for N minutes/seconds" — include timerSeconds (integer). E.g. "5 minutes" → 300.
- "todo-add": "add X to my list/tasks" — include todoItem with the task text.
- "todo-read": "what's on my list?" / "show my tasks" — just respond saying the list will be shown.
- "todo-clear": "clear my list" / "delete all tasks" — confirm in response.
- "open-url": "open Netflix/Spotify/WhatsApp Web/etc." — include url field with the best guessed URL.
- "exam-countdown": user asks about exam dates, days till exams, semester test schedule — respond with days/date info in "response" field.

Rules:
- Math/facts: use "general", compute yourself. No google-search for answerable questions.
- Jokes/riddles: use "general" and tell a short one in "response".
- Unit conversion: use "general" and give the answer directly.
- Translation: use "translator"
- If asked who made you: say ${userName} made you.
- College questions: use "general" with info below.

COLLEGE INFO:
${collegeInfo}${notesContext}${langInstruction}`

    for (const model of MODELS) {
        for (const apiKey of apiKeys) {
            try {
                const text = await callGroq(apiKey, model, systemPrompt, command)
                console.log(`✅ Groq success [model=${model}, key=...${apiKey.slice(-6)}]`)
                return text
            } catch (err) {
                const status = err.response?.status
                const isRateLimit = status === 429 || status === 503
                if (isRateLimit) {
                    console.warn(`⚠️  Rate limited [model=${model}, key=...${apiKey.slice(-6)}] — trying next key/model...`)
                    continue
                }
                console.warn(`⚠️  Groq error [${status || err.message}] on key ...${apiKey.slice(-6)}, trying next...`)
            }
        }
    }

    throw new GroqRateLimitError()
}

export default groqResponse
