/**
 * Starting questionnaires for new clients. Every client begins on GENERAL;
 * David can later ask Claude for tailored questions and swap them in from the profile.
 */

const GENERAL_STAGES = [
  {
    id: 'pre',
    title: 'Before we meet',
    intro: 'A few quick questions so our first session goes straight to what matters. About 5 to 10 minutes. You can type or speak your answers, and save and come back anytime.',
    unlock: 'start',
    sections: [
      {
        id: 'business',
        title: 'Your business',
        questions: [
          { id: 'what_you_do', type: 'long', label: 'In a sentence or two, what does your business do, and who are your customers?', required: true },
          { id: 'team', type: 'text', label: 'Who works in the business, and what does each person handle?', help: 'Sales, operations, office, field work, etc.' },
          { id: 'lead_sources', type: 'multi', label: 'Where do most new customers come from?', options: ['Website', 'Phone calls', 'Walk-ins', 'Referrals', 'Social media', 'Ads', 'Other'] }
        ]
      },
      {
        id: 'tools',
        title: 'Your tools today',
        questions: [
          { id: 'tools_used', type: 'multi', label: 'Which of these do you use to run the business?', options: ['QuickBooks or other accounting', 'Square, Stripe or other payments', 'Spreadsheets', 'Google Workspace', 'Microsoft 365', 'A booking or scheduling app', 'Paper', 'Other'] },
          { id: 'double_entry', type: 'long', label: 'Is there information you or your team type in more than once?', help: 'For example, a customer\'s details in a quote, then again in the invoice.' },
          { id: 'texting', type: 'yesno', label: 'Do you or your team text customers from personal phones?' }
        ]
      },
      {
        id: 'priorities',
        title: 'What matters most',
        questions: [
          { id: 'top_problem', type: 'long', label: 'If one thing in your day-to-day got easier this month, what would you pick?', required: true },
          { id: 'time_sink', type: 'long', label: 'What task eats the most time each week that feels like it shouldn\'t?' },
          { id: 'success', type: 'long', label: 'Six months from now, what would make working together clearly worth it?' }
        ]
      },
      {
        id: 'ready',
        title: 'For our session',
        questions: [
          { id: 'examples_ok', type: 'yesno', label: 'Can you have a few real examples handy when we meet (a recent quote, invoice or order)?', help: 'Real examples show exactly how things flow. Nothing leaves your hands.' },
          { id: 'best_times', type: 'text', label: 'What days and times work best for a 2-hour session?' }
        ]
      }
    ]
  },
  {
    id: 'deep',
    title: 'How the work flows',
    intro: 'Thanks for the session. These questions fill in the details so I can design something that fits how you actually work.',
    unlock: 'manual',
    sections: [
      {
        id: 'flow',
        title: 'Your workflow',
        questions: [
          { id: 'sale_steps', type: 'long', label: 'Walk me through a typical sale or job, from first contact to getting paid.', required: true },
          { id: 'follow_up', type: 'long', label: 'What happens when a customer goes quiet after a quote or first contact?' },
          { id: 'invoicing', type: 'long', label: 'How do invoices get made and sent, and who follows up on late payments?' },
          { id: 'inventory', type: 'long', label: 'If you keep stock or order supplies, how do you know when to reorder?' }
        ]
      },
      {
        id: 'guardrails',
        title: 'Guardrails',
        questions: [
          { id: 'never_wrong', type: 'long', label: 'What can never go wrong? (for example, a wrong price to a customer, or a double charge)' },
          { id: 'sensitive', type: 'text', label: 'Is any information sensitive that only certain people should see?' }
        ]
      }
    ]
  }
];

export const TEMPLATES = {
  general: { label: 'General small business', stages: GENERAL_STAGES }
};

/** Builds a full checklist for a new client from a template. */
export function checklistFromTemplate(key, client, notes = []) {
  const t = TEMPLATES[key] || TEMPLATES.general;
  return {
    version: 1,
    client: { slug: client.slug, name: client.name, business: client.business || '', email: client.email || '', repo: '' },
    stages: JSON.parse(JSON.stringify(t.stages)),
    internal: {
      goal: 'Find the one bottleneck that costs them the most, and the systems that touch it.',
      prep: ['Read their Stage 1 answers before the session.', 'Ask Claude for tailored Stage 2 questions if their industry needs them.'],
      notes,
      wrapup: ['Read back the #1 bottleneck in their words and confirm it.', 'Release Stage 2 from the dashboard.', 'Send the written summary within 2 days.']
    }
  };
}

/** lowercase-with-dashes slug from name + business, max 48 chars. */
export function slugify(...parts) {
  const s = parts.filter(Boolean).join(' ').toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/g, '');
  return s || 'client';
}
