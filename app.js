(() => {
  'use strict';

  // ===== Configuration =====
  const GEMINI_MODEL = 'gemini-3.1-flash-lite-preview';
  const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
  const SYSTEM_INSTRUCTION =
    'Translate the given text naturally into the specified target language, preserving conversational context and nuance. Output ONLY the translated text. Do not include greetings, explanations, quotation marks, or markdown formatting.';

  const STORAGE_KEYS = {
    API_KEY: 'rt_translator_gemini_api_key',
    LANG: 'rt_translator_target_lang',
  };

  const MAX_ROLLING_LINES = 3;

  const LANGUAGES = {
    'ja-JP': { koName: '일본어', enName: 'Japanese' },
    'en-US': { koName: '영어', enName: 'English' },
    'zh-CN': { koName: '중국어', enName: 'Simplified Chinese' },
    'es-ES': { koName: '스페인어', enName: 'Spanish' },
    'fr-FR': { koName: '프랑스어', enName: 'French' },
    'de-DE': { koName: '독일어', enName: 'German' },
    'vi-VN': { koName: '베트남어', enName: 'Vietnamese' },
    'th-TH': { koName: '태국어', enName: 'Thai' },
  };

  // ===== DOM Elements =====
  const el = {
    apiStatusBtn: document.getElementById('api-status-btn'),
    settingsBtn: document.getElementById('settings-btn'),
    micToggleBtn: document.getElementById('mic-toggle-btn'),
    micBtnLabel: document.getElementById('mic-btn-label'),
    speechLangBadge: document.getElementById('speech-lang-badge'),
    speechStateLabel: document.getElementById('speech-state-label'),
    clearSpeechBtn: document.getElementById('clear-speech-btn'),
    speechOriginalBox: document.getElementById('speech-original-box'),
    koreanTranslationBox: document.getElementById('korean-translation-box'),
    incomingLoading: document.getElementById('incoming-loading'),

    langSelect: document.getElementById('lang-select'),
    koreanInput: document.getElementById('korean-input'),
    clearInputBtn: document.getElementById('clear-input-btn'),
    translateBtn: document.getElementById('translate-btn'),
    targetLangTag: document.getElementById('target-lang-tag'),
    outgoingLoading: document.getElementById('outgoing-loading'),
    translatedOutput: document.getElementById('translated-output'),
    copyBtn: document.getElementById('copy-btn'),
    copyBtnLabel: document.getElementById('copy-btn-label'),

    settingsModal: document.getElementById('settings-modal'),
    closeSettingsBtn: document.getElementById('close-settings-btn'),
    settingsForm: document.getElementById('settings-form'),
    apiKeyInput: document.getElementById('api-key-input'),
    toggleKeyVisibility: document.getElementById('toggle-key-visibility'),
    deleteKeyBtn: document.getElementById('delete-key-btn'),
    toast: document.getElementById('toast'),
  };

  // ===== App State =====
  const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;

  let currentLang = loadSavedLang();
  let recognition = null;
  let shouldBeListening = false;
  let restartTimer = null;
  let interimTranscript = '';
  let speechEntries = []; // [{ id, original, translation, pending }]
  let nextEntryId = 1;
  let activeIncomingCount = 0;

  let outgoingAbortController = null;
  let lastTranslatedOutput = '';
  let toastTimer = null;
  let copyResetTimer = null;

  // ===== Storage Helpers =====
  function getApiKey() {
    try {
      return (localStorage.getItem(STORAGE_KEYS.API_KEY) || '').trim();
    } catch {
      return '';
    }
  }

  function saveApiKey(key) {
    try {
      const cleaned = key.trim();
      if (cleaned) {
        localStorage.setItem(STORAGE_KEYS.API_KEY, cleaned);
      } else {
        localStorage.removeItem(STORAGE_KEYS.API_KEY);
      }
    } catch {
      showToast('브라우저 저장소에 접근할 수 없습니다.');
    }
  }

  function loadSavedLang() {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.LANG);
      if (saved && LANGUAGES[saved]) return saved;
    } catch {
      // ignore storage errors
    }
    return 'ja-JP';
  }

  function saveLang(langCode) {
    try {
      localStorage.setItem(STORAGE_KEYS.LANG, langCode);
    } catch {
      // ignore storage errors
    }
  }

  // ===== UI Helpers =====
  function showToast(message, duration = 2600) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, duration);
  }

  function updateApiStatusUI() {
    const hasKey = Boolean(getApiKey());
    el.apiStatusBtn.hidden = hasKey;
  }

  function syncLanguageUI() {
    const langInfo = LANGUAGES[currentLang] || LANGUAGES['ja-JP'];
    el.langSelect.value = currentLang;
    el.speechLangBadge.textContent = langInfo.koName;
    el.targetLangTag.textContent = langInfo.koName;
  }

  function updateMicUI(isListening) {
    el.micToggleBtn.classList.toggle('is-listening', isListening);
    el.micToggleBtn.setAttribute('aria-pressed', String(isListening));
    el.micBtnLabel.textContent = isListening ? '듣는 중 · 중지' : '음성 인식 시작';
    el.speechStateLabel.textContent = isListening ? '실시간 인식 중' : '대기 중';
    el.speechStateLabel.classList.toggle('is-active', isListening);
  }

  function updateIncomingLoadingUI() {
    el.incomingLoading.hidden = activeIncomingCount <= 0;
  }

  function renderSpeechBoxes() {
    const hasFinalEntries = speechEntries.length > 0;
    const hasInterim = Boolean(interimTranscript.trim());
    el.clearSpeechBtn.hidden = !hasFinalEntries && !hasInterim;

    // 1. Render Top Box ("음성 원문") — strictly max 3 visible lines
    el.speechOriginalBox.innerHTML = '';
    if (!hasFinalEntries && !hasInterim) {
      const p = document.createElement('p');
      p.className = 'placeholder-text';
      p.textContent = '상대방이 말하면 인식된 원문이 최대 3줄까지 표시됩니다.';
      el.speechOriginalBox.appendChild(p);
    } else {
      const visibleFinals = hasInterim
        ? speechEntries.slice(-(MAX_ROLLING_LINES - 1))
        : speechEntries.slice(-MAX_ROLLING_LINES);

      const totalCount = visibleFinals.length + (hasInterim ? 1 : 0);

      visibleFinals.forEach((entry, idx) => {
        const p = document.createElement('p');
        p.className = getLineClass(idx, totalCount, false);
        p.textContent = entry.original;
        el.speechOriginalBox.appendChild(p);
      });

      if (hasInterim) {
        const p = document.createElement('p');
        p.className = 'rolling-line is-interim';
        p.textContent = interimTranscript.trim();
        el.speechOriginalBox.appendChild(p);
      }
    }

    // 2. Render Middle Box ("한국어 번역본") — synced with finalized sentences (max 3 lines)
    el.koreanTranslationBox.innerHTML = '';
    if (!hasFinalEntries) {
      const p = document.createElement('p');
      p.className = 'placeholder-text';
      p.textContent = '인식된 문장이 끝나면 한국어 번역이 실시간으로 표시됩니다.';
      el.koreanTranslationBox.appendChild(p);
    } else {
      const visibleTranslations = speechEntries.slice(-MAX_ROLLING_LINES);
      const totalCount = visibleTranslations.length;

      visibleTranslations.forEach((entry, idx) => {
        const p = document.createElement('p');
        if (entry.pending) {
          p.className = 'rolling-line is-interim';
          p.textContent = '번역 중...';
        } else {
          p.className = getLineClass(idx, totalCount, false);
          p.textContent = entry.translation || '번역 결과를 가져오지 못했습니다.';
        }
        el.koreanTranslationBox.appendChild(p);
      });
    }
  }

  function getLineClass(index, total, isInterim) {
    if (isInterim) return 'rolling-line is-interim';
    if (index === total - 1) return 'rolling-line is-latest';
    if (total === 3 && index === 0) return 'rolling-line is-old';
    return 'rolling-line is-mid';
  }

  function renderOutgoingOutput(text, isPlaceholder = false) {
    el.translatedOutput.innerHTML = '';
    if (isPlaceholder || !text) {
      const p = document.createElement('p');
      p.className = 'placeholder-text';
      p.textContent = text || '번역된 외국어 문장이 여기에 표시됩니다.';
      el.translatedOutput.appendChild(p);
      lastTranslatedOutput = '';
      el.copyBtn.disabled = true;
    } else {
      el.translatedOutput.textContent = text;
      lastTranslatedOutput = text;
      el.copyBtn.disabled = false;
    }
  }

  // ===== Gemini API Translation Engine =====
  async function translateText(text, targetLanguageName, signal) {
    const apiKey = getApiKey();
    if (!apiKey) {
      openSettingsModal();
      throw new Error('NO_API_KEY');
    }

    const payload = {
      systemInstruction: {
        parts: [{ text: SYSTEM_INSTRUCTION }],
      },
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `Target language: ${targetLanguageName}\nText: ${text}`,
            },
          ],
        },
      ],
      generationConfig: {
        thinkingConfig: {
          thinkingBudget: 0,
        },
        temperature: 0.2,
      },
    };

    const response = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      let errMsg = `API 요청 실패 (${response.status})`;
      try {
        const errData = await response.json();
        if (errData?.error?.message) {
          errMsg = errData.error.message;
        }
      } catch {
        // fallback to status error
      }
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new Error(`API 키를 확인해 주세요: ${errMsg}`);
      }
      throw new Error(errMsg);
    }

    const data = await response.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const translated = parts
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();

    if (!translated) {
      throw new Error('번역 결과가 비어 있습니다.');
    }

    return translated;
  }

  // ===== Incoming Speech Handling =====
  async function handleFinalizedSpeech(sentence) {
    const cleaned = sentence.trim();
    if (!cleaned) return;

    const entry = {
      id: nextEntryId++,
      original: cleaned,
      translation: '',
      pending: true,
    };

    speechEntries.push(entry);
    if (speechEntries.length > MAX_ROLLING_LINES) {
      speechEntries.shift();
    }

    renderSpeechBoxes();

    activeIncomingCount += 1;
    updateIncomingLoadingUI();

    try {
      const translated = await translateText(cleaned, 'Korean');
      const target = speechEntries.find((item) => item.id === entry.id);
      if (target) {
        target.translation = translated;
        target.pending = false;
      }
    } catch (err) {
      const target = speechEntries.find((item) => item.id === entry.id);
      if (target) {
        target.pending = false;
        target.translation =
          err.message === 'NO_API_KEY'
            ? '설정에서 Gemini API 키를 입력해 주세요.'
            : '번역 오류';
      }
      if (err.message === 'NO_API_KEY') {
        showToast('먼저 설정에서 Gemini API 키를 저장해 주세요.');
      } else {
        showToast(err.message || '번역 중 오류가 발생했습니다.');
      }
    } finally {
      activeIncomingCount = Math.max(0, activeIncomingCount - 1);
      updateIncomingLoadingUI();
      renderSpeechBoxes();
    }
  }

  function createRecognitionInstance() {
    if (!SpeechRecognitionAPI) return null;

    const rec = new SpeechRecognitionAPI();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = currentLang;

    rec.onstart = () => {
      updateMicUI(true);
    };

    rec.onresult = (event) => {
      let liveInterim = '';

      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result[0]?.transcript || '';

        if (result.isFinal) {
          interimTranscript = '';
          handleFinalizedSpeech(transcript);
        } else {
          liveInterim += transcript;
        }
      }

      if (liveInterim) {
        interimTranscript = liveInterim;
        renderSpeechBoxes();
      }
    };

    rec.onerror = (event) => {
      const code = event.error;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        shouldBeListening = false;
        clearTimeout(restartTimer);
        updateMicUI(false);
        showToast('마이크 권한이 필요합니다. 브라우저 설정에서 허용해 주세요.');
      } else if (code === 'audio-capture') {
        shouldBeListening = false;
        clearTimeout(restartTimer);
        updateMicUI(false);
        showToast('마이크를 찾을 수 없습니다.');
      } else if (code === 'network') {
        showToast('음성 인식 네트워크 오류가 발생했습니다.');
      }
    };

    rec.onend = () => {
      interimTranscript = '';
      renderSpeechBoxes();

      if (shouldBeListening) {
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          if (!shouldBeListening) return;
          try {
            rec.lang = currentLang;
            rec.start();
          } catch {
            // Ignore InvalidStateError if already started
          }
        }, 220);
      } else {
        updateMicUI(false);
      }
    };

    return rec;
  }

  function startSpeechRecognition() {
    if (!SpeechRecognitionAPI) {
      showToast('이 브라우저는 음성 인식을 지원하지 않습니다. Chrome 또는 Safari를 이용해 주세요.');
      return;
    }

    if (!getApiKey()) {
      showToast('실시간 번역을 위해 먼저 Gemini API 키를 설정해 주세요.');
      openSettingsModal();
      return;
    }

    if (!recognition) {
      recognition = createRecognitionInstance();
    }

    shouldBeListening = true;
    recognition.lang = currentLang;

    try {
      recognition.start();
      updateMicUI(true);
    } catch {
      updateMicUI(true);
    }
  }

  function stopSpeechRecognition() {
    shouldBeListening = false;
    clearTimeout(restartTimer);
    interimTranscript = '';

    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // ignore if already stopped
      }
    }

    updateMicUI(false);
    renderSpeechBoxes();
  }

  function toggleSpeechRecognition() {
    if (shouldBeListening) {
      stopSpeechRecognition();
    } else {
      startSpeechRecognition();
    }
  }

  function restartRecognitionForLanguageChange() {
    if (!shouldBeListening || !recognition) return;
    try {
      recognition.stop();
      // onend handler will automatically restart with updated currentLang
    } catch {
      // ignore
    }
  }

  // ===== Outgoing Korean Translation =====
  async function handleOutgoingTranslate() {
    const sourceText = el.koreanInput.value.trim();
    if (!sourceText) {
      showToast('번역할 한국어를 입력해 주세요.');
      el.koreanInput.focus();
      return;
    }

    if (!getApiKey()) {
      showToast('먼저 설정에서 Gemini API 키를 저장해 주세요.');
      openSettingsModal();
      return;
    }

    if (outgoingAbortController) {
      outgoingAbortController.abort();
    }
    outgoingAbortController = new AbortController();

    const langInfo = LANGUAGES[currentLang] || LANGUAGES['ja-JP'];
    el.outgoingLoading.hidden = false;
    el.translateBtn.disabled = true;

    try {
      const translated = await translateText(
        sourceText,
        langInfo.enName,
        outgoingAbortController.signal
      );
      renderOutgoingOutput(translated, false);
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (err.message !== 'NO_API_KEY') {
        showToast(err.message || '번역 중 오류가 발생했습니다.');
      }
    } finally {
      el.outgoingLoading.hidden = true;
      el.translateBtn.disabled = false;
    }
  }

  async function handleCopyOutput() {
    if (!lastTranslatedOutput) return;

    let copied = false;
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(lastTranslatedOutput);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      const helper = document.createElement('textarea');
      helper.value = lastTranslatedOutput;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.focus();
      helper.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      document.body.removeChild(helper);
    }

    if (copied) {
      el.copyBtn.classList.add('is-copied');
      el.copyBtnLabel.textContent = '복사됨';
      showToast('번역 결과를 복사했습니다.');
      clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        el.copyBtn.classList.remove('is-copied');
        el.copyBtnLabel.textContent = '복사';
      }, 1800);
    } else {
      showToast('복사에 실패했습니다. 텍스트를 길게 눌러 복사해 주세요.');
    }
  }

  // ===== Settings Modal =====
  function openSettingsModal() {
    el.apiKeyInput.value = getApiKey();
    el.apiKeyInput.type = 'password';
    el.toggleKeyVisibility.textContent = '보기';
    el.settingsModal.hidden = false;
    setTimeout(() => el.apiKeyInput.focus(), 50);
  }

  function closeSettingsModal() {
    el.settingsModal.hidden = true;
  }

  // ===== Event Listeners =====
  el.micToggleBtn.addEventListener('click', toggleSpeechRecognition);

  el.clearSpeechBtn.addEventListener('click', () => {
    speechEntries = [];
    interimTranscript = '';
    renderSpeechBoxes();
  });

  el.langSelect.addEventListener('change', (e) => {
    const nextLang = e.target.value;
    if (!LANGUAGES[nextLang]) return;
    currentLang = nextLang;
    saveLang(currentLang);
    syncLanguageUI();

    if (recognition) {
      recognition.lang = currentLang;
      restartRecognitionForLanguageChange();
    }

    showToast(`언어가 ${LANGUAGES[currentLang].koName}(으)로 변경되었습니다.`);
  });

  el.koreanInput.addEventListener('input', () => {
    el.clearInputBtn.hidden = !el.koreanInput.value;
  });

  el.koreanInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      handleOutgoingTranslate();
    }
  });

  el.clearInputBtn.addEventListener('click', () => {
    el.koreanInput.value = '';
    el.clearInputBtn.hidden = true;
    el.koreanInput.focus();
  });

  el.translateBtn.addEventListener('click', handleOutgoingTranslate);
  el.copyBtn.addEventListener('click', handleCopyOutput);

  el.settingsBtn.addEventListener('click', openSettingsModal);
  el.apiStatusBtn.addEventListener('click', openSettingsModal);
  el.closeSettingsBtn.addEventListener('click', closeSettingsModal);

  el.settingsModal.addEventListener('click', (e) => {
    if (e.target === el.settingsModal) {
      closeSettingsModal();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.settingsModal.hidden) {
      closeSettingsModal();
    }
  });

  el.toggleKeyVisibility.addEventListener('click', () => {
    const isHidden = el.apiKeyInput.type === 'password';
    el.apiKeyInput.type = isHidden ? 'text' : 'password';
    el.toggleKeyVisibility.textContent = isHidden ? '숨김' : '보기';
  });

  el.settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const enteredKey = el.apiKeyInput.value.trim();
    if (!enteredKey) {
      showToast('API 키를 입력해 주세요.');
      el.apiKeyInput.focus();
      return;
    }
    saveApiKey(enteredKey);
    updateApiStatusUI();
    closeSettingsModal();
    showToast('API 키가 저장되었습니다.');
  });

  el.deleteKeyBtn.addEventListener('click', () => {
    saveApiKey('');
    el.apiKeyInput.value = '';
    updateApiStatusUI();
    showToast('저장된 API 키를 삭제했습니다.');
  });

  window.addEventListener('pagehide', () => {
    if (shouldBeListening) {
      stopSpeechRecognition();
    }
  });

  // ===== Initialization & PWA Service Worker =====
  function init() {
    syncLanguageUI();
    updateApiStatusUI();
    renderSpeechBoxes();
    renderOutgoingOutput('', true);

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {
          // Service worker registration skipped if unsupported context
        });
      });
    }
  }

  init();
})();
