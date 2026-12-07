const industryContent = {
  service: {
    kicker: 'FIELD SERVICE CONFIGURATION',
    title: 'Turn every repair into a better next visit.',
    description: 'Capture symptoms, diagnostics, corrective actions, parts, measurements, and verification—then return relevant history before the next job.',
    subject: 'Asset', activity: 'Service visit', outcome: 'Verified repair memory',
    workflow: ['Arrive', 'Inspect', 'Diagnose', 'Repair', 'Verify']
  },
  delivery: {
    kicker: 'DELIVERY CONFIGURATION',
    title: 'Make every exception clear, complete, and defensible.',
    description: 'Log arrivals, condition, refusals, signatures, photos, delays, and handoffs through a voice-guided delivery workflow.',
    subject: 'Shipment', activity: 'Delivery stop', outcome: 'Verified delivery record',
    workflow: ['Arrive', 'Inspect', 'Deliver', 'Document', 'Close']
  },
  healthcare: {
    kicker: 'HEALTHCARE OPERATIONS CONFIGURATION',
    title: 'Capture operational context without losing the human conversation.',
    description: 'Support organization-approved visit workflows, observations, actions, follow-up items, and human review with configurable governance.',
    subject: 'Patient or case', activity: 'Visit or round', outcome: 'Reviewed operational note',
    workflow: ['Check in', 'Observe', 'Document', 'Review', 'Complete']
  },
  manufacturing: {
    kicker: 'MANUFACTURING CONFIGURATION',
    title: 'Turn every defect and correction into plant memory.',
    description: 'Connect machine conditions, measurements, downtime, root causes, corrective actions, and verified restart outcomes.',
    subject: 'Machine or line', activity: 'Production event', outcome: 'Verified process knowledge',
    workflow: ['Detect', 'Isolate', 'Correct', 'Test', 'Release']
  }
};

const header = document.querySelector('.site-header');
const navToggle = document.querySelector('.nav-toggle');
const nav = document.querySelector('.site-nav');
const demoWindow = document.querySelector('.demo-window');
const demoButton = document.querySelector('.mic-button');
const demoLabel = document.querySelector('.mic-label');

if (document.querySelector('[data-plan-price]')) {
  fetch('/api/plans', { credentials: 'same-origin', cache: 'no-store' })
    .then(async response => {
      if (!response.ok) throw new Error('pricing_unavailable');
      return response.json();
    })
    .then(result => {
      const plans = result.plans || {};
      if (plans.nexus_core?.mode !== 'live' || plans.nexus_pro?.mode !== 'live') return;
      for (const [plan, details] of Object.entries(result.plans || {})) {
        document.querySelectorAll(`[data-plan-price="${plan}"]`).forEach(element => {
          element.textContent = `${details.mode === 'sandbox' ? 'Sandbox: ' : ''}${new Intl.NumberFormat('en-US', {
            style: 'currency', currency: details.currency.toUpperCase(), maximumFractionDigits: 2
          }).format(details.unit_amount / 100)}`;
          element.setAttribute('aria-label', `${details.mode === 'sandbox' ? 'Sandbox' : 'Current'} price`);
        });
      }
      document.querySelectorAll('[data-trial-cta]').forEach(link => {
        link.setAttribute('href', link.dataset.trialHref);
        link.textContent = link.dataset.trialLabel;
      });
      document.querySelectorAll('[data-trial-only]').forEach(element => {
        element.hidden = false;
      });
    })
    .catch(() => {
      document.querySelectorAll('[data-plan-price]').forEach(element => {
        element.textContent = 'Price unavailable';
      });
    });
}

window.addEventListener('scroll', () => header.classList.toggle('scrolled', window.scrollY > 16));

navToggle.addEventListener('click', () => {
  const open = nav.classList.toggle('open');
  navToggle.setAttribute('aria-expanded', String(open));
});

document.querySelectorAll('.site-nav a').forEach(link => link.addEventListener('click', () => {
  nav.classList.remove('open');
  navToggle.setAttribute('aria-expanded', 'false');
}));

demoButton.addEventListener('click', () => {
  demoWindow.classList.remove('playing');
  void demoWindow.offsetWidth;
  demoWindow.classList.add('playing');
  demoLabel.textContent = 'Nexus captured the record';
  setTimeout(() => demoLabel.textContent = 'Run voice demo', 2600);
});

document.querySelectorAll('[data-industry]').forEach(button => {
  button.addEventListener('click', () => {
    document.querySelectorAll('[data-industry]').forEach(item => item.setAttribute('aria-selected', 'false'));
    button.setAttribute('aria-selected', 'true');
    const data = industryContent[button.dataset.industry];
    document.querySelector('#industry-kicker').textContent = data.kicker;
    document.querySelector('#industry-title').textContent = data.title;
    document.querySelector('#industry-description').textContent = data.description;
    document.querySelector('#industry-subject').textContent = data.subject;
    document.querySelector('#industry-activity').textContent = data.activity;
    document.querySelector('#industry-outcome').textContent = data.outcome;
    data.workflow.forEach((value, index) => document.querySelector(`#wf-${index + 1}`).textContent = value);
  });
});

const pilotForm = document.querySelector('#pilot-form');
if (pilotForm) {
  const submitButton = pilotForm.querySelector('button[type="submit"]');
  const status = pilotForm.querySelector('.form-status');
  let turnstileToken = '';
  let widgetId = null;
  let isSending = false;

  const setFormStatus = (message, kind = '') => {
    status.classList.remove('error', 'success');
    if (kind) status.classList.add(kind);
    status.textContent = message;
  };

  const setChallengeState = token => {
    turnstileToken = token || '';
    submitButton.disabled = !turnstileToken || isSending;
    submitButton.textContent = turnstileToken ? 'Request a pilot conversation' : 'Complete verification to continue';
  };

  fetch('/api/pilot-config', { cache: 'no-store' })
    .then(async response => {
      if (!response.ok) throw new Error('Pilot request verification is unavailable. Please email kevin@amohelix.com.');
      const config = await response.json();
      if (!config.enabled || !config.siteKey) throw new Error('Pilot request verification is not configured. Please email kevin@amohelix.com.');
      return config;
    })
    .then(config => new Promise((resolve, reject) => {
      const render = () => {
        if (!window.turnstile) return reject(new Error('Could not load the verification service. Please email kevin@amohelix.com.'));
        widgetId = window.turnstile.render('#pilot-turnstile', {
          sitekey: config.siteKey,
          action: 'pilot_request',
          callback: token => setChallengeState(token),
          'expired-callback': () => setChallengeState(''),
          'error-callback': () => {
            setChallengeState('');
            setFormStatus('Verification failed to load. Please refresh or email kevin@amohelix.com.', 'error');
          },
        });
        resolve();
      };
      if (window.turnstile) return render();
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.onload = render;
      script.onerror = () => reject(new Error('Could not load the verification service. Please email kevin@amohelix.com.'));
      document.head.append(script);
    }))
    .catch(error => setFormStatus(error.message, 'error'));

  pilotForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!turnstileToken || isSending) return;
    const payload = Object.fromEntries(new FormData(pilotForm).entries());
    isSending = true;
    submitButton.disabled = true;
    submitButton.textContent = 'Sending request';
    setFormStatus('Sending your pilot request…');
    try {
      const response = await fetch(pilotForm.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, turnstileToken, page: window.location.href }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.message || 'We could not send the request. Please try again.');
      setFormStatus('Request received. We will review it and follow up.', 'success');
      pilotForm.reset();
    } catch (error) {
      setFormStatus(error.message || 'We could not send the request. Please try again.', 'error');
    } finally {
      isSending = false;
      if (widgetId !== null && window.turnstile) window.turnstile.reset(widgetId);
      setChallengeState('');
    }
  });
}

const observer = new IntersectionObserver(entries => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      entry.target.classList.add('visible');
      observer.unobserve(entry.target);
    }
  });
}, { threshold: 0.12 });

document.querySelectorAll('.reveal').forEach(element => observer.observe(element));

const year = document.querySelector('#year');
if (year) year.textContent = new Date().getFullYear();
