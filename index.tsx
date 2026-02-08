
import { translations, quizQuestions, professions } from './data';
import { marked } from 'marked';
import './index.css';

// Helper: Wait function for retries
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Helper: Debounce function
function debounce<T extends (...args: any[]) => void>(func: T, delay: number): (...args: Parameters<T>) => void {
  let timeoutId: ReturnType<typeof setTimeout>;
  return function(this: any, ...args: Parameters<T>) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => func.apply(this, args), delay);
  };
}

// --- SMART CACHING SYSTEM START ---
const CACHE_PREFIX = 'app_cache_v2_';
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 Hours Cache

const getCachedData = (key: string) => {
    try {
        const item = localStorage.getItem(CACHE_PREFIX + key);
        if (!item) return null;
        
        const { timestamp, payload } = JSON.parse(item);
        const now = Date.now();
        
        if (now - timestamp > CACHE_TTL) {
            localStorage.removeItem(CACHE_PREFIX + key);
            return null;
        }
        return payload;
    } catch (e) {
        console.warn("Cache read error:", e);
        return null;
    }
};

const setCachedData = (key: string, payload: any) => {
    try {
        const entry = { timestamp: Date.now(), payload };
        localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
    } catch (e) {
        // If storage is full, clear old cache items
        try {
            localStorage.clear(); 
            const entry = { timestamp: Date.now(), payload };
            localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
        } catch (innerE) {
            console.warn("Cache write failed:", innerE);
        }
    }
};
// --- SMART CACHING SYSTEM END ---

// --- RATE LIMITER CLASS START ---
class RateLimiter {
    private queue: Array<{ task: () => Promise<any>; resolve: (value: any) => void; reject: (reason?: any) => void }> = [];
    private timestamps: number[] = [];
    private readonly rpmLimit: number;
    private processing = false;

    constructor(limit: number) {
        this.rpmLimit = limit;
    }

    add<T>(task: () => Promise<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            this.queue.push({ task, resolve, reject });
            this.process();
        });
    }

    private async process() {
        if (this.processing) return;
        this.processing = true;

        while (this.queue.length > 0) {
            const now = Date.now();
            this.timestamps = this.timestamps.filter(t => now - t < 60000);

            if (this.timestamps.length < this.rpmLimit) {
                const item = this.queue.shift();
                if (item) {
                    this.timestamps.push(Date.now());
                    item.task()
                        .then(result => item.resolve(result))
                        .catch(error => item.reject(error));
                    await new Promise(r => setTimeout(r, 200)); 
                }
            } else {
                const oldest = this.timestamps[0];
                const waitTime = 60000 - (now - oldest) + 100;
                if (waitTime > 0) {
                    await new Promise(r => setTimeout(r, waitTime));
                }
            }
        }
        this.processing = false;
    }
}

const apiRateLimiter = new RateLimiter(10);
// --- RATE LIMITER CLASS END ---

const root = document.getElementById('root') as HTMLElement;
const headerTitle = document.getElementById('header-title') as HTMLElement;
const footerText = document.getElementById('footer-text') as HTMLElement;
const langSwitcherContainer = document.getElementById('lang-switcher') as HTMLElement;
const headerActionsContainer = document.getElementById('header-actions') as HTMLElement;

// 1. Initial State
const initialState = {
  currentView: 'welcome',
  viewHistory: ['welcome'],
  currentLanguage: localStorage.getItem('preferredLanguage') || 'de',
  currentQuestionIndex: 0,
  userName: '',
  userAge: '',
  userAnswers: [] as any[], 
  userAnswersMap: {} as Record<string, any>, 
  professionsSearchTerm: '',
  professionsCurrentPage: 1,
  professionsAIState: { isLoading: false, results: null as any, error: null as string | null },
  savedResults: { isLoading: false, data: [] as any[], error: null as string | null },
  jobSearchState: { isLoading: false, results: null as any, error: null as string | null, sources: [], lastSearchTimestamp: 0, isFallback: false },
  jobSearchQuery: { title: '', location: '', radius: '20' },
  recentSearches: {
    jobs: JSON.parse(localStorage.getItem('recentJobSearches') || '[]'),
    professions: JSON.parse(localStorage.getItem('recentProfessionSearches') || '[]'),
  },
  resumeState: {
    fullName: '', jobTitle: '', email: '', phone: '', address: '', summary: '', skills: '', photo: null, 
    selectedTemplate: 'modern',
    experience: [{ id: Date.now(), company: '', position: '', startDate: '', endDate: '', description: '' }],
    education: [{ id: Date.now(), school: '', degree: '', startDate: '', endDate: '' }],
    isOptimizing: false, isEnhancingPhoto: false,
  },
  isAdminAuthenticated: false,
  loginError: null as string | null,
  activeReport: null as any,
  isNewReport: false,
  generationError: null as string | null,
  loadingMessage: null as string | null,
};

// 2. Reducer
const appReducer = (state: typeof initialState, action: any) => {
  switch (action.type) {
    case 'NAVIGATE_TO':
      return { ...state, currentView: action.payload, viewHistory: [...state.viewHistory, action.payload], generationError: null };
    case 'NAVIGATE_BACK': {
      if (state.viewHistory.length <= 1) return { ...state, currentView: 'welcome', viewHistory: ['welcome'] };
      const newHistory = [...state.viewHistory];
      newHistory.pop();
      return { ...state, currentView: newHistory[newHistory.length - 1], viewHistory: newHistory, generationError: null };
    }
    case 'NAVIGATE_HOME':
      return { ...state, currentView: 'welcome', viewHistory: ['welcome'], generationError: null };
    case 'SET_LANGUAGE':
      localStorage.setItem('preferredLanguage', action.payload);
      return { ...state, currentLanguage: action.payload };
    case 'NAVIGATE_TO_QUIZ_INTRO':
        return { ...state, currentView: 'quizIntro', viewHistory: [...state.viewHistory, 'quizIntro'] };
    case 'START_QUIZ':
      return { ...state, currentView: 'quiz', viewHistory: [...state.viewHistory, 'quiz'], currentQuestionIndex: 0, userAnswers: [], userAnswersMap: {} };
    case 'SET_QUESTION_INDEX':
      return { ...state, currentQuestionIndex: action.payload };
    case 'SET_USER_ANSWERS':
      return { ...state, userAnswers: action.payload.answers, userAnswersMap: { ...state.userAnswersMap, ...action.payload.mapUpdate }, userName: action.payload.name || state.userName, userAge: action.payload.age || state.userAge };
    case 'LOGIN_SUCCESS':
      return { ...state, isAdminAuthenticated: true, loginError: null, currentView: 'savedResultsList', viewHistory: [...state.viewHistory, 'savedResultsList'] };
    case 'LOGIN_FAIL':
      return { ...state, loginError: action.payload };
    case 'LOGOUT':
      return { ...state, isAdminAuthenticated: false, loginError: null, currentView: 'welcome', viewHistory: ['welcome'] };
    case 'REPORTS_LOAD_START':
        return { ...state, savedResults: { isLoading: true, data: [], error: null } };
    case 'REPORTS_LOAD_SUCCESS':
        return { ...state, savedResults: { isLoading: false, data: action.payload, error: null } };
    case 'REPORTS_LOAD_FAILURE':
        return { ...state, savedResults: { isLoading: false, data: [], error: action.payload } };
    case 'SET_ACTIVE_REPORT':
        return { ...state, activeReport: action.payload.report, isNewReport: action.payload.isNew, currentView: 'results', viewHistory: [...state.viewHistory, 'results'], generationError: null };
    case 'GENERATION_ERROR':
        return { ...state, currentView: 'generationError', generationError: action.payload, viewHistory: [...state.viewHistory, 'generationError'] };
    case 'SET_PROFESSIONS_STATE':
        return { ...state, professionsSearchTerm: action.payload.searchTerm, professionsCurrentPage: action.payload.page };
    case 'PROFESSIONS_AI_SEARCH_START':
        return { ...state, professionsAIState: { isLoading: true, results: null, error: null } };
    case 'PROFESSIONS_AI_SEARCH_SUCCESS':
        return { ...state, professionsAIState: { isLoading: false, results: action.payload, error: null } };
    case 'PROFESSIONS_AI_SEARCH_ERROR':
        return { ...state, professionsAIState: { isLoading: false, results: null, error: action.payload } };
    case 'JOB_SEARCH_START':
      return { ...state, jobSearchState: { ...state.jobSearchState, isLoading: true, results: null, error: null, sources: [], isFallback: false } };
    case 'JOB_SEARCH_SUCCESS':
      return { ...state, jobSearchState: { isLoading: false, results: action.payload.results, error: null, sources: action.payload.sources, lastSearchTimestamp: Date.now(), isFallback: action.payload.isFallback || false } };
    case 'JOB_SEARCH_ERROR':
      return { ...state, jobSearchState: { ...state.jobSearchState, isLoading: false, results: null, error: action.payload, sources: [] } };
    case 'SET_JOB_SEARCH_QUERY':
        return { ...state, jobSearchQuery: { ...state.jobSearchQuery, ...action.payload } };
    case 'ADD_RECENT_JOB_SEARCH': {
        const { title, location } = action.payload;
        if (!title || !location) return state;
        const newEntry = { title, location };
        const filtered = state.recentSearches.jobs.filter((item: any) => !(item.title.toLowerCase() === title.toLowerCase() && item.location.toLowerCase() === location.toLowerCase()));
        const newJobs = [newEntry, ...filtered].slice(0, 5);
        localStorage.setItem('recentJobSearches', JSON.stringify(newJobs));
        return { ...state, recentSearches: { ...state.recentSearches, jobs: newJobs } };
    }
    case 'ADD_RECENT_PROFESSION_SEARCH': {
        const term = action.payload;
        if (!term) return state;
        const filtered = state.recentSearches.professions.filter((item: any) => item.toLowerCase() !== term.toLowerCase());
        const newProfessions = [term, ...filtered].slice(0, 5);
        localStorage.setItem('recentProfessionSearches', JSON.stringify(newProfessions));
        return { ...state, recentSearches: { ...state.recentSearches, professions: newProfessions } };
    }
    case 'UPDATE_RESUME_FIELD':
        return { ...state, resumeState: { ...state.resumeState, [action.payload.field]: action.payload.value } };
    case 'UPDATE_RESUME_EXPERIENCE':
        const newExperience = state.resumeState.experience.map(item => item.id === action.payload.id ? { ...item, [action.payload.field]: action.payload.value } : item);
        return { ...state, resumeState: { ...state.resumeState, experience: newExperience } };
    case 'ADD_RESUME_EXPERIENCE':
        return { ...state, resumeState: { ...state.resumeState, experience: [...state.resumeState.experience, { id: Date.now(), company: '', position: '', startDate: '', endDate: '', description: '' }] } };
    case 'REMOVE_RESUME_EXPERIENCE':
        return { ...state, resumeState: { ...state.resumeState, experience: state.resumeState.experience.filter(i => i.id !== action.payload) } };
    case 'UPDATE_RESUME_EDUCATION':
        const newEducation = state.resumeState.education.map(item => item.id === action.payload.id ? { ...item, [action.payload.field]: action.payload.value } : item);
        return { ...state, resumeState: { ...state.resumeState, education: newEducation } };
    case 'ADD_RESUME_EDUCATION':
        return { ...state, resumeState: { ...state.resumeState, education: [...state.resumeState.education, { id: Date.now(), school: '', degree: '', startDate: '', endDate: '' }] } };
    case 'REMOVE_RESUME_EDUCATION':
        return { ...state, resumeState: { ...state.resumeState, education: state.resumeState.education.filter(i => i.id !== action.payload) } };
    case 'SET_RESUME_TEMPLATE':
        return { ...state, resumeState: { ...state.resumeState, selectedTemplate: action.payload } };
    case 'SET_VIEW_LOADING':
        return { ...state, currentView: 'loading', loadingMessage: null, viewHistory: [...state.viewHistory, 'loading'] };
    case 'UPDATE_LOADING_MSG':
        return { ...state, loadingMessage: action.payload };
    default:
      return state;
  }
};

// 3. Store
const createStore = (reducer: any, initialState: any) => {
  let state = initialState;
  const listeners: any[] = [];
  const getState = () => state;
  const dispatch = (action: any, options = { silent: false }) => {
    state = reducer(state, action);
    if (!options.silent) {
        listeners.forEach(listener => listener(state));
    }
  };
  const subscribe = (listener: any) => {
    listeners.push(listener);
    return () => { const index = listeners.indexOf(listener); if (index > -1) listeners.splice(index, 1); };
  };
  return { getState, dispatch, subscribe };
};

const store = createStore(appReducer, initialState);

// API Wrapper for DeepSeek via OpenRouter
const callDeepSeek = async (params: { contents: string, config?: any }, retries = 1, initialDelay = 1000) => {
    const apiKey = process.env.API_KEY;
    const model = "deepseek/deepseek-r1-0528:free";

    // Build Messages
    const messages = [];
    if (params.config?.systemInstruction) {
        messages.push({ role: "system", content: params.config.systemInstruction });
    }
    messages.push({ role: "user", content: params.contents });

    return apiRateLimiter.add(async () => {
        let currentDelay = initialDelay;
        for (let i = 0; i <= retries; i++) {
            try {
                const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
                    method: "POST",
                    headers: {
                        "Authorization": `Bearer ${apiKey}`,
                        "Content-Type": "application/json",
                        "HTTP-Referer": window.location.href, 
                        "X-Title": "Career Advisor App"
                    },
                    body: JSON.stringify({
                        model: model,
                        messages: messages
                    })
                });

                if (!response.ok) {
                    if (response.status === 429) {
                        console.warn("Quota exceeded.");
                        throw new Error("QUOTA_EXCEEDED");
                    }
                    const err = await response.json();
                    throw new Error(err.error?.message || `API Error: ${response.status}`);
                }

                const data = await response.json();
                let content = data.choices?.[0]?.message?.content || "";

                // R1 models often include <think> tags. Strip them for clean output.
                content = content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

                // Return structure compatible with previous logic (using .text)
                return { text: content };

            } catch (error: any) {
                if (error.message === "QUOTA_EXCEEDED" || i === retries) {
                    throw error;
                }
                await wait(currentDelay);
                currentDelay *= 2;
            }
        }
    });
};

const t = (key: string) => (translations as any)[store.getState().currentLanguage][key] || key;

// Render Helpers
const renderReadBtn = (text: string) => {
    const safeText = text.replace(/'/g, "&apos;").replace(/"/g, "&quot;");
    return `<button class="read-text-btn" data-text="${safeText}" aria-label="Read text aloud"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg></button>`;
};

const renderMicBtn = (targetInputId: string) => {
    return `<button class="mic-btn" data-target="${targetInputId}" aria-label="Speak answer" type="button"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg></button>`;
};

const stopSpeaking = () => { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); };
const speakText = (text: string) => {
    stopSpeaking();
    if ('speechSynthesis' in window) {
        const msg = new SpeechSynthesisUtterance();
        msg.text = text;
        const currentLang = store.getState().currentLanguage;
        let langCode = 'de-DE';
        switch(currentLang) { case 'ar': langCode = 'ar-SA'; break; case 'en': langCode = 'en-US'; break; case 'tr': langCode = 'tr-TR'; break; case 'uk': langCode = 'uk-UA'; break; case 'de': langCode = 'de-DE'; break; }
        msg.lang = langCode;
        window.speechSynthesis.speak(msg);
    }
};

const startDictation = (inputId: string) => {
    // @ts-ignore
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) { alert("Browser doesn't support speech recognition."); return; }
    const recognition = new SpeechRecognition();
    const currentLang = store.getState().currentLanguage;
    let langCode = 'de-DE';
     switch(currentLang) { case 'ar': langCode = 'ar-SA'; break; case 'en': langCode = 'en-US'; break; case 'tr': langCode = 'tr-TR'; break; case 'uk': langCode = 'uk-UA'; break; case 'de': langCode = 'de-DE'; break; }
    recognition.lang = langCode;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    const micBtn = document.querySelector(`.mic-btn[data-target="${inputId}"]`);
    micBtn?.classList.add('listening');
    recognition.start();
    recognition.onresult = (event: any) => {
        const speechResult = event.results[0][0].transcript;
        const input = document.getElementById(inputId) as HTMLInputElement;
        if (input) { input.value = speechResult; input.dispatchEvent(new Event('input')); }
        micBtn?.classList.remove('listening');
    };
    recognition.onspeechend = () => { recognition.stop(); micBtn?.classList.remove('listening'); };
    recognition.onerror = (event: any) => { console.error('Speech error', event.error); micBtn?.classList.remove('listening'); };
};

const getLoaderHtml = () => {
  const renderTeeth = (count: number) => {
      let html = '';
      for(let i=0; i<count; i++) {
          const deg = (360/count) * i;
          html += `<div class="tooth" style="transform: rotate(${deg}deg)"></div>`;
      }
      return html;
  };
  return `<div class="gears-container" role="status" aria-label="Loading"><div class="gear-wrapper big"><div class="gear">${renderTeeth(8)}<div class="center"><div class="axle"></div></div></div></div><div class="gear-wrapper small"><div class="gear">${renderTeeth(6)}<div class="center"><div class="axle"></div></div></div></div></div>`;
};

// --- RENDER FUNCTIONS ---

const renderLanguageSwitcher = (state: typeof initialState) => {
    const currentLangName = (translations as any)[state.currentLanguage].langName;
    const otherLangs = Object.keys(translations).filter(lang => lang !== state.currentLanguage);
    const chevronIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="chevron-icon"><path d="m6 9 6 6 6-6"/></svg>`;
    langSwitcherContainer.innerHTML = `<div class="lang-switcher-dropdown"><button class="lang-btn-current">${currentLangName}${chevronIcon}</button><div class="lang-dropdown-content"><ul>${otherLangs.map(lang => `<li><button class="lang-option-btn" data-lang="${lang}">${(translations as any)[lang].langName}</button></li>`).join('')}</ul></div></div>`;
};

const renderHeaderActions = (state: typeof initialState) => {
    if (state.isAdminAuthenticated) {
        headerActionsContainer.innerHTML = `<button id="view-reports-btn" class="btn secondary">${t('viewReports')}</button><button id="logout-btn" class="btn">${t('logout')}</button>`;
    } else {
        headerActionsContainer.innerHTML = `<button id="admin-login-btn" class="btn">${t('adminLogin')}</button>`;
    }
};

const renderTopNav = (state: typeof initialState) => {
    const isRTL = (translations as any)[state.currentLanguage].dir === 'rtl';
    const backButton = `<button id="top-back-btn" class="btn secondary small-btn">${t('back')}</button>`;
    const homeButton = `<button id="top-home-btn" class="btn secondary small-btn">${t('home')}</button>`;
    return `<div class="top-nav-container">${isRTL ? homeButton : backButton}${isRTL ? backButton : homeButton}</div>`;
};

const renderWelcome = (state: typeof initialState) => {
  const titleText = t('welcomeTitle');
  const descText = t('welcomeDesc');
  const mainContentHTML = `<h1>${titleText} ${renderReadBtn(titleText)}</h1><p>${descText} ${renderReadBtn(descText)}</p><div class="welcome-actions"><div id="start-quiz-card" class="action-card primary"><h3>${t('startQuiz')}</h3><p>${t('startQuizDesc')}</p></div><div id="create-cv-card" class="action-card"><h3>${t('createResume')}</h3><p>${t('createResumeDesc')}</p></div><div id="browse-professions-card" class="action-card"><h3>${t('browseProfessions')}</h3><p>${t('browseProfessionsDesc')}</p></div><div id="job-search-card" class="action-card"><h3>${t('searchAvailableJobs')}</h3><p>${t('searchAvailableJobsDesc')}</p></div></div>`;
  const adminExtraContent = state.isAdminAuthenticated ? `<div class="admin-extra-section"><div class="admin-extra-content"><h3>${t('futureProjectTitle')}</h3><p>${t('futureProjectDesc')}</p></div><div class="admin-extra-content"><h3>${t('futureProjectTitle')}</h3><p>${t('futureProjectDesc')}</p></div></div>` : '';
  root.innerHTML = `<div class="page-container"><div class="container welcome-container">${mainContentHTML}${adminExtraContent}</div></div>`;
};

const renderQuizIntro = (state: typeof initialState) => {
    const introTitle = t('quizIntroTitle');
    const introDesc = t('quizIntroDesc');
    root.innerHTML = `<div class="page-container"><div class="container quiz-intro-container">${renderTopNav(state)}<h1>${introTitle} ${renderReadBtn(introTitle)}</h1><p>${introDesc} ${renderReadBtn(introDesc)}</p><button id="start-quiz-now-btn" class="btn">${t('quizIntroStartBtn')}</button></div></div>`;
};

const getNextValidIndex = (currentIndex: number, questions: any[], userAnswersMap: any) => {
    let nextIndex = currentIndex + 1;
    while (nextIndex < questions.length) {
        if (!questions[nextIndex].trigger) return nextIndex;
        const { questionId, values } = questions[nextIndex].trigger;
        if (values.includes(userAnswersMap[questionId])) return nextIndex;
        nextIndex++;
    }
    return -1;
};

const renderQuiz = (state: typeof initialState) => {
  const questions = (quizQuestions as any)[state.currentLanguage];
  if (!questions || questions.length === 0) { root.innerHTML = `<div class="page-container"><div class="container"><p>${t('loading')}</p></div></div>`; return; }
  const question = questions[state.currentQuestionIndex];
  if (!question) { root.innerHTML = `<div class="page-container"><div class="container"><p>${t('errorText')}</p></div></div>`; return; }
  const progress = ((state.currentQuestionIndex) / questions.length) * 100;
  const nextIndex = getNextValidIndex(state.currentQuestionIndex, questions, state.userAnswersMap);
  const isLastQuestion = nextIndex === -1;
  const value = state.userAnswersMap[question.id] || '';
  let questionContent;

  if (question.type === 'text') questionContent = `<div class="quiz-input-group"><label>${question.question}</label><div class="input-wrapper">${question.id === 'name' ? `<input type="text" id="quiz-input" value="${value}" placeholder="${t('answerHere')}">` : `<textarea id="quiz-input" rows="5" placeholder="${t('answerHere')}">${value}</textarea>`}${renderMicBtn('quiz-input')}</div></div>`;
  else if (question.type === 'number') questionContent = `<div class="quiz-input-group"><label>${question.question}</label><div class="input-wrapper"><input type="number" id="quiz-input" value="${value}" placeholder="${t('answerHere')}">${renderMicBtn('quiz-input')}</div></div>`;
  else questionContent = `<div class="options-list">${question.options.map((option: string) => `<button type="button" class="option-text-row ${value === option ? 'selected' : ''}" data-option="${option}"><span class="radio-circle"></span><span class="option-text">${option}</span></button>`).join('')}</div>`;

  root.innerHTML = `<div class="page-container"><div class="container quiz-container">${renderTopNav(state)}<div class="progress-bar"><div class="progress-bar-inner" style="width: ${progress}%"></div></div><p class="question-text">${question.question} ${renderReadBtn(question.question)}</p>${questionContent}<div class="quiz-nav"><button type="button" id="back-btn" class="btn secondary" ${state.currentQuestionIndex === 0 ? 'disabled' : ''}>${t('back')}</button>${isLastQuestion ? `<button type="button" id="finish-btn" class="btn">${t('getResults')}</button>` : `<button type="button" id="next-btn" class="btn">${t('next')}</button>`}</div></div></div>`;
};

const renderLoading = (title: string, desc: string) => {
  root.innerHTML = `<div class="page-container"><div class="container loader-container">${getLoaderHtml()}<h2 class="loading-title">${title}</h2><p class="loading-desc">${desc}</p></div></div>`;
};

const renderResults = async (state: typeof initialState) => {
  const { activeReport: results } = state;
  if (!results) { store.dispatch({ type: 'NAVIGATE_HOME' }); return; }
  const personalitySummaryHtml = await marked.parse(results.personalitySummary);
  const careerAdviceHtml = await marked.parse(results.careerAdvice);
  const cleanPersonality = results.personalitySummary.replace(/[*#]/g, '');
  const cleanAdvice = results.careerAdvice.replace(/[*#]/g, '');

  root.innerHTML = `<div class="page-container"><div class="container results-container">${renderTopNav(state)}<div class="results-header-section"><h1>${t('resultsTitleFor').replace('{name}', results.userName || t('you'))}</h1><p class="results-subtitle">${t('quizIntroDesc')}</p></div><div class="creative-card animate-delay-1"><h2><svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg> ${t('personalitySummary')} ${renderReadBtn(cleanPersonality)}</h2><div class="creative-card-content">${personalitySummaryHtml}</div></div><section class="creative-jobs-section animate-delay-2"><h2>${t('recommendedPaths')}</h2><div class="creative-jobs-grid">${results.jobSuggestions.map((job: any) => `<div class="creative-job-card"><div class="job-card-header"><h3>${job.title} ${renderReadBtn(`${job.title}. ${job.description}`)}</h3></div><div class="job-card-body"><p><strong>${t('schemaDescription') || 'Description'}:</strong> ${job.description}</p><div style="margin-top:10px; padding:10px; background:#f0f8ff; border-radius:5px;"><strong>💡 ${t('schemaWhyFit')}:</strong> ${job.whyThisFits || ''}</div><div style="margin-top:10px; padding:10px; background:#fff3e0; border-radius:5px;"><strong>🚀 ${t('schemaNextSteps')}:</strong> ${job.nextSteps || ''}</div></div><div class="job-card-footer"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg><span>${job.details.length > 60 ? job.details.substring(0, 60) + '...' : job.details}</span></div></div>`).join('')}</div></section><div class="creative-card creative-advice-card animate-delay-3" style="margin-top: 3rem;"><h2><svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> ${t('careerAdvice')} ${renderReadBtn(cleanAdvice)}</h2><div class="card-content">${careerAdviceHtml}</div></div><div class="results-actions-bar"><button id="print-btn" class="btn secondary">${t('printReport')}</button><button id="save-btn" class="btn" >${t('saveReport')}</button></div></div></div>`;
};

const renderJobSearch = (state: typeof initialState) => {
    const { isLoading, results, error } = state.jobSearchState;
    const { title, location, radius } = state.jobSearchQuery;
    const { jobs } = state.recentSearches;
    
    let recentSearchesHtml = '';
    if (jobs.length > 0) {
        recentSearchesHtml = `<div class="recent-searches"><span>${t('recentSearches')}:</span><div class="recent-tags">${jobs.map((job: any) => `<button class="recent-tag-btn" data-type="job" data-title="${job.title}" data-location="${job.location}">${job.title} in ${job.location}</button>`).join('')}</div></div>`;
    }

    let resultsHtml = '';
    if (isLoading) {
        resultsHtml = `<div class="job-search-container" style="text-align:center;">${getLoaderHtml()}<p>${t('jobSearchLoading')}</p></div>`;
    } else if (error) {
        resultsHtml = `<p class="error-message">${error === 'QUOTA_EXCEEDED' ? t('quotaExceededError') : error}</p>`;
    } else if (results && results.opportunities && results.opportunities.length > 0) {
        resultsHtml = `<div class="creative-jobs-grid" style="margin-top: 2rem;">${results.opportunities.map((opp: any) => {
            const isDirect = opp.type && (opp.type.toLowerCase().includes('official') || opp.type.toLowerCase().includes('company'));
            let safeUrl = opp.url; if (!safeUrl.startsWith('http')) safeUrl = 'https://' + safeUrl;
            return `<div class="creative-job-card opportunity-card"><div class="job-card-header" style="background: ${isDirect ? 'var(--primary-gradient)' : 'linear-gradient(135deg, #34495e 0%, #2c3e50 100%)'}"><h3>${opp.title}</h3><span class="opp-badge ${isDirect ? 'badge-direct' : 'badge-portal'}">${opp.type || 'Job'}</span></div><div class="job-card-body"><h4 style="margin: 0 0 0.5rem 0; color: var(--text-color);">${opp.organization}</h4><p style="margin-bottom: 0.5rem; font-size: 0.9rem; color: #666;">📍 ${opp.location || 'Deutschland'}</p>${opp.snippet ? `<p style="font-size: 0.85rem; font-style: italic; color: #777; margin-bottom: 1rem;">"${opp.snippet}"</p>` : ''}<div style="margin-top: auto; display: flex; gap: 0.5rem;"><a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="btn small-btn" style="flex: 1; justify-content: center;">${t('visitSite')} &rarr;</a></div></div></div>`;
        }).join('')}</div>`;
    } else if (results) {
         resultsHtml = `<p style="margin-top: 2rem;">${t('noJobsFound')}</p>`;
    }

    root.innerHTML = `<div class="page-container"><div class="container job-search-container">${renderTopNav(state)}<h1>${t('searchAvailableJobs')}</h1><p>${t('jobSearchDesc')}</p><div class="job-search-form" style="display:flex; flex-direction:column; gap:1rem; margin-bottom:2rem;"><input type="text" id="job-title-input" placeholder="${t('jobTitlePlaceholder')}" value="${title}"><input type="text" id="job-location-input" placeholder="${t('locationPlaceholder')}" value="${location}"><div class="radius-control"><label for="radius-slider">${t('radiusLabel')} <span id="radius-value">${radius}</span> km</label><input type="range" id="radius-slider" min="5" max="100" step="5" value="${radius}"></div><button id="perform-job-search-btn" class="btn">${t('search')}</button>${recentSearchesHtml}</div><div id="job-search-results-container">${resultsHtml}</div></div></div>`;
};

const renderResumeCreator = (state: typeof initialState) => {
    root.innerHTML = `<div class="page-container"><div class="container resume-builder-container">${renderTopNav(state)}<h1>${t('resumeTitle')}</h1><p>Resume Builder Coming Soon (Restoring...)</p></div></div>`;
};

const renderProfessionsList = (state: typeof initialState) => {
    const { isLoading, results, error } = state.professionsAIState;
    const { professions: recentProfessions } = state.recentSearches;
    let recentSearchesHtml = recentProfessions.length > 0 ? `<div class="recent-searches"><span>${t('recentSearches')}:</span><div class="recent-tags">${recentProfessions.map((term: string) => `<button class="recent-tag-btn" data-type="profession" data-term="${term}">${term}</button>`).join('')}</div></div>` : '';
    let html = `<div class="page-container"><div class="container professions-container">${renderTopNav(state)}<h1>${t('browseProfessions')}</h1><div class="professions-controls" style="display:flex; flex-direction: column; gap:0.5rem; margin-bottom:2rem;"><div style="display:flex; gap:0.5rem;"><input type="search" id="search-professions" placeholder="${t('searchPlaceholder')}" value="${state.professionsSearchTerm}"><button id="ai-search-btn" class="btn" style="white-space:nowrap;">${t('searchOnline')}</button></div>${recentSearchesHtml}</div><div id="professions-grid" class="creative-jobs-grid">`;
    
    if (isLoading) { html += `<div style="grid-column: 1/-1; text-align: center;">${getLoaderHtml()}<p>${t('loadingAIResults')}</p></div>`; } 
    else if (error) { html += `<div style="grid-column: 1/-1;"><p class="error-message">${error}</p></div>`; } 
    else if (results && results.length > 0) {
        html += results.map((p: any) => `<div class="creative-job-card"><div class="job-card-header"><h3>${p.title}</h3></div><div class="job-card-body"><p>${p.description}</p><br><strong>${t('type') || 'Type'}:</strong> ${p.type}</div><div class="job-card-footer"><a href="${p.url}" target="_blank" class="btn small-btn" style="width:100%; justify-content:center;">${t('viewOnBerufenet')} &rarr;</a></div></div>`).join('');
    } else { html += `<p style="grid-column: 1/-1; text-align: center;">${t('noAIResults')}</p>`; }
    html += `</div></div></div>`;
    root.innerHTML = html;
};

const renderSavedResultsList = (state: typeof initialState) => {
    root.innerHTML = `<div class="page-container"><div class="container saved-reports-container">${renderTopNav(state)}<h1>${t('savedReportsTitle')}</h1><p>Stored Reports (Restoring...)</p></div></div>`;
};

const renderAdminLogin = (state: typeof initialState) => {
    root.innerHTML = `<div class="page-container login-page-wrapper"><div class="container admin-login-container">${renderTopNav(state)}<h1>${t('login')}</h1><form id="login-form" class="login-form"><div class="input-group-glass"><input type="text" id="username" required autocomplete="off"><label for="username">${t('username')}</label></div><div class="input-group-glass"><input type="password" id="password" required><label for="password">${t('password')}</label></div><button type="submit" class="btn login-btn">${t('login')}</button></form>${state.loginError ? `<p class="error-message glass-error">${state.loginError}</p>` : ''}</div></div>`;
};

const renderGenerationError = (state: typeof initialState) => {
    root.innerHTML = `<div class="page-container"><div class="container error-container">${renderTopNav(state)}<div style="text-align: center; margin-bottom: 1rem;"><svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg></div><h2 style="text-align: center;">${t('errorText')}</h2><p style="text-align: center;">${state.generationError || ''}</p><div style="display: flex; justify-content: center; margin-top: 2rem;"><button id="top-home-btn" class="btn">${t('home')}</button></div></div></div>`;
};

// API LOGIC
export const getLiveJobs = async (jobTitle: string, location: string, radius: number) => {
    const CACHE_KEY = `job_search_v15_${jobTitle.trim().toLowerCase()}_${location.trim().toLowerCase()}_${radius}`;
    const cachedResult = getCachedData(CACHE_KEY);
    if (cachedResult) {
        store.dispatch({ type: 'JOB_SEARCH_SUCCESS', payload: cachedResult });
        store.dispatch({ type: 'ADD_RECENT_JOB_SEARCH', payload: { title: jobTitle, location } });
        return;
    }

    store.dispatch({ type: 'JOB_SEARCH_START' });
    try {
        // Updated prompt for DeepSeek R1 to generate structured data without search tools
        const prompt = `
        ROLE: Economical Job Search Assistant.
        USER QUERY: Find job opportunities for '${jobTitle}' in '${location}' (radius ${radius}km).

        INSTRUCTIONS:
        1. Identify 5 plausible companies or organizations in or near ${location} that typically hire for '${jobTitle}'.
        2. Generate a JSON response with hypothetical but realistic job listings based on your knowledge of the German job market.
        3. Do NOT invent fake URLs if you don't know them. Use the main career page URL if known, or a general job board search URL.

        OUTPUT JSON ONLY (No markdown formatting):
        {
            "opportunities": [
                {
                    "title": "Role Title",
                    "organization": "Company Name",
                    "location": "${location}",
                    "url": "https://www.company-site.de/karriere",
                    "type": "Official Career Page",
                    "snippet": "Brief description of the role."
                }
            ]
        }
        `;

        const response = await callDeepSeek({ contents: prompt });
        const text = response.text || "";
        const jsonStart = text.indexOf('{');
        const jsonEnd = text.lastIndexOf('}');
        let cleanJson = "{}";
        if (jsonStart !== -1 && jsonEnd !== -1) cleanJson = text.substring(jsonStart, jsonEnd + 1);
        const results = JSON.parse(cleanJson);
        const payload = { results, sources: [] }; 
        setCachedData(CACHE_KEY, payload);
        store.dispatch({ type: 'JOB_SEARCH_SUCCESS', payload });
        store.dispatch({ type: 'ADD_RECENT_JOB_SEARCH', payload: { title: jobTitle, location } });
    } catch (error: any) {
        store.dispatch({ type: 'JOB_SEARCH_ERROR', payload: error.message });
    }
};

const performBerufenetSearch = async (term: string) => {
    store.dispatch({ type: 'PROFESSIONS_AI_SEARCH_START' });
    try {
        const prompt = `
        Find 3-5 official German job titles related to "${term}". 
        For each, provide the standard Berufenet (arbeitsagentur.de) URL structure if known, or a Google Search URL.
        
        OUTPUT JSON ONLY:
        { "professions": [{ "title": "German Title", "description": "Short summary", "type": "Ausbildung/Studium", "url": "https://web.arbeitsagentur.de/berufenet/..." }] }
        `;
        const response = await callDeepSeek({ contents: prompt });
        const text = response.text || "";
        const jsonStart = text.indexOf('{');
        const jsonEnd = text.lastIndexOf('}');
        let cleanJson = "{}";
        if (jsonStart !== -1 && jsonEnd !== -1) cleanJson = text.substring(jsonStart, jsonEnd + 1);
        
        const data = JSON.parse(cleanJson);
        store.dispatch({ type: 'PROFESSIONS_AI_SEARCH_SUCCESS', payload: data.professions });
        store.dispatch({ type: 'ADD_RECENT_PROFESSION_SEARCH', payload: term });
    } catch (error: any) {
        store.dispatch({ type: 'PROFESSIONS_AI_SEARCH_ERROR', payload: error.message });
    }
};

const getAIResults = async () => {
  store.dispatch({ type: 'SET_VIEW_LOADING' });
  const state = store.getState();
  
  const questions = (quizQuestions as any)[state.currentLanguage];
  let formattedAnswers = '';
  Object.keys(state.userAnswersMap).forEach(key => { const q = questions.find((q: any) => q.id === key); if (q) formattedAnswers += `${q.question}: ${state.userAnswersMap[key]}\n`; });

  try {
    const prompt = `${t('promptIntro')}\n${formattedAnswers}\n\n${t('promptInstruction')}
    
    IMPORTANT: Provide the response in strict JSON format matching this structure:
    {
      "userName": "Name",
      "personalitySummary": "Markdown text...",
      "jobSuggestions": [
        {
          "title": "Job Title",
          "description": "...",
          "details": "Duration, Salary...",
          "whyThisFits": "...",
          "nextSteps": "..."
        }
      ],
      "careerAdvice": "Markdown text..."
    }
    
    Output JSON only. Do not include markdown code blocks around the JSON.`;

    const response = await callDeepSeek({
        contents: prompt,
        config: { systemInstruction: t('systemInstruction') }
    });
    
    // Clean up response if it contains markdown code blocks
    let cleanText = response.text!.replace(/```json/g, '').replace(/```/g, '').trim();
    // Ensure we only have the JSON object
    const start = cleanText.indexOf('{');
    const end = cleanText.lastIndexOf('}');
    if (start !== -1 && end !== -1) {
        cleanText = cleanText.substring(start, end + 1);
    }

    const resultJson = JSON.parse(cleanText);
    resultJson.savedDate = new Date().toISOString();
    store.dispatch({ type: 'SET_ACTIVE_REPORT', payload: { report: resultJson, isNew: true } });
  } catch(error: any) {
    store.dispatch({ type: 'GENERATION_ERROR', payload: error.message });
  }
};

const renderApp = (state: typeof initialState) => {
  stopSpeaking(); 
  headerTitle.textContent = t('headerTitle');
  footerText.textContent = t('footerText');
  renderLanguageSwitcher(state);
  renderHeaderActions(state);

  switch (state.currentView) {
    case 'quizIntro': renderQuizIntro(state); break;
    case 'quiz': renderQuiz(state); break;
    case 'loading': renderLoading(state.loadingMessage || t('loadingTitle'), t('loadingDesc')); break;
    case 'results': renderResults(state); break;
    case 'generationError': renderGenerationError(state); break;
    case 'professionsList': renderProfessionsList(state); break;
    case 'jobSearch': renderJobSearch(state); break;
    case 'resumeCreator': renderResumeCreator(state); break;
    case 'savedResultsList': renderSavedResultsList(state); break;
    case 'adminLogin': renderAdminLogin(state); break;
    default: renderWelcome(state); break;
  }
};

function initEventListeners() {
    const debouncedGetLiveJobs = debounce(() => {
        const title = (document.getElementById('job-title-input') as HTMLInputElement)?.value;
        const loc = (document.getElementById('job-location-input') as HTMLInputElement)?.value;
        const radius = (document.getElementById('radius-slider') as HTMLInputElement)?.value;
        if (title && title.length > 2 && loc && loc.length > 2) getLiveJobs(title, loc, parseInt(radius));
    }, 2500);

    document.body.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        const state = store.getState();

        if (target.closest('.lang-btn-current')) { document.querySelector('.lang-switcher-dropdown')?.classList.toggle('open'); return; }
        const langBtn = target.closest('.lang-option-btn') as HTMLElement;
        if (langBtn) { store.dispatch({ type: 'SET_LANGUAGE', payload: langBtn.dataset.lang }); return; }
        if (!target.closest('.lang-switcher-dropdown')) { document.querySelector('.lang-switcher-dropdown')?.classList.remove('open'); }

        if (target.closest('#header-title') || target.closest('#top-home-btn')) { store.dispatch({ type: 'NAVIGATE_HOME' }); return; }
        if (target.closest('#top-back-btn')) { store.dispatch({ type: 'NAVIGATE_BACK' }); return; }
        
        if (target.closest('#start-quiz-card') || target.closest('#start-quiz-now-btn')) { state.currentView === 'welcome' ? store.dispatch({ type: 'NAVIGATE_TO_QUIZ_INTRO' }) : store.dispatch({ type: 'START_QUIZ' }); return; }
        if (target.closest('#create-cv-card') || target.closest('#create-cv-btn')) { store.dispatch({ type: 'NAVIGATE_TO', payload: 'resumeCreator' }); return; }
        if (target.closest('#browse-professions-card')) { store.dispatch({ type: 'NAVIGATE_TO', payload: 'professionsList' }); return; }
        if (target.closest('#job-search-card')) { store.dispatch({ type: 'NAVIGATE_TO', payload: 'jobSearch' }); return; }
        
        if (target.closest('#admin-login-btn')) { store.dispatch({ type: 'NAVIGATE_TO', payload: 'adminLogin' }); return; }
        if (target.closest('#logout-btn')) { store.dispatch({ type: 'LOGOUT' }); return; }

        const optionRow = target.closest('.option-text-row') as HTMLElement;
        if (optionRow) { document.querySelectorAll('.option-text-row.selected').forEach(b => b.classList.remove('selected')); optionRow.classList.add('selected'); return; }
        if (target.closest('#next-btn')) { 
            const q = (quizQuestions as any)[state.currentLanguage][state.currentQuestionIndex];
            let val = '';
            if (q.type === 'text' || q.type === 'number') { val = (document.getElementById('quiz-input') as HTMLInputElement)?.value; } 
            else { val = (document.querySelector('.option-text-row.selected') as HTMLElement)?.dataset.option || ''; }
            if (val) {
                store.dispatch({ type: 'SET_USER_ANSWERS', payload: { answers: [...state.userAnswers], mapUpdate: { ...state.userAnswersMap, [q.id]: val }, name: q.id === 'name' ? val : state.userName, age: q.id === 'age' ? val : state.userAge }});
                store.dispatch({ type: 'SET_QUESTION_INDEX', payload: getNextValidIndex(state.currentQuestionIndex, (quizQuestions as any)[state.currentLanguage], { ...state.userAnswersMap, [q.id]: val }) });
            }
            return;
        }
        if (target.closest('#finish-btn')) { getAIResults(); return; }
        if (target.closest('#perform-job-search-btn')) {
            const title = (document.getElementById('job-title-input') as HTMLInputElement).value;
            const loc = (document.getElementById('job-location-input') as HTMLInputElement).value;
            const radius = (document.getElementById('radius-slider') as HTMLInputElement).value;
            if (title && loc) getLiveJobs(title, loc, parseInt(radius));
            return;
        }
        if (target.closest('#ai-search-btn')) { const term = (document.getElementById('search-professions') as HTMLInputElement).value; if (term) performBerufenetSearch(term); return; }
        const recentTag = target.closest('.recent-tag-btn') as HTMLElement;
        if (recentTag) {
            if (recentTag.dataset.type === 'job') {
                store.dispatch({ type: 'SET_JOB_SEARCH_QUERY', payload: { title: recentTag.dataset.title, location: recentTag.dataset.location } }, { silent: true });
                getLiveJobs(recentTag.dataset.title!, recentTag.dataset.location!, 20);
            } else if (recentTag.dataset.type === 'profession') {
                store.dispatch({ type: 'SET_PROFESSIONS_STATE', payload: { searchTerm: recentTag.dataset.term, page: 1 } }, { silent: true });
                performBerufenetSearch(recentTag.dataset.term!);
            }
            return;
        }
        const readBtn = target.closest('.read-text-btn') as HTMLElement;
        if (readBtn && readBtn.dataset.text) { speakText(readBtn.dataset.text); return; }
        const mic = target.closest('.mic-btn') as HTMLElement;
        if (mic) { startDictation(mic.dataset.target!); return; }
    });

    document.body.addEventListener('input', (e) => {
        const target = e.target as HTMLInputElement;
        if (target.id === 'radius-slider') { document.getElementById('radius-value')!.textContent = target.value; store.dispatch({ type: 'SET_JOB_SEARCH_QUERY', payload: { radius: target.value } }, { silent: true }); }
        if (target.id === 'job-title-input') { store.dispatch({ type: 'SET_JOB_SEARCH_QUERY', payload: { title: target.value } }, { silent: true }); debouncedGetLiveJobs(); }
        if (target.id === 'job-location-input') { store.dispatch({ type: 'SET_JOB_SEARCH_QUERY', payload: { location: target.value } }, { silent: true }); debouncedGetLiveJobs(); }
    });
}

const initApp = () => {
    if (!process.env.API_KEY) { root.innerHTML = `<div class="container error-container"><p class="error-message">API Key Missing</p></div>`; return; }
    store.subscribe((state: any) => { renderApp(state); });
    initEventListeners();
    renderApp(store.getState());
};

initApp();
