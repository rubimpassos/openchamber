// Scripted turns for the coordinator and the native Bot conversation tools.
export const BOT_PAGE_TURNS = [
  {
    id: "verify_bot_session_start_parallel",
    prompt: "Review checkout labels and discount states in parallel.",
    steps: [{
      text: "I will open a conversation for each review.",
      callsForPrompt: (prompt) => {
        const projectId = /Fixture project: (path_[\w-]+)/.exec(prompt)?.[1];
        if (!projectId) throw new Error("The Bot verification prompt must name the fixture project ID.");
        return [
          { title: "Checkout labels", prompt: "Open a catalog decision about checkout labels." },
          { title: "Discount states", prompt: "Review checkout discount states.", model: "perf/wait-for-stop" },
        ].map((work) => ({
          name: "openchamber",
          arguments: { action: "session.create", parameters: { ...work, projectId, returnResult: true } },
        }));
      },
    }],
    answer: "The work conversations are in the session list.\n",
  },
  {
    id: "verify_bot_session_auxiliary",
    prompt: "Delegate the checkout wording check to an execution session.",
    steps: [{
      text: "I will delegate the wording check.",
      calls: [{
        name: "openchamber",
        arguments: { action: "session.create", parameters: {
          title: "Checkout wording check", prompt: "Compare the fixture checkout labels.", model: "perf/wait-for-stop", ownWork: true,
        } },
      }],
    }],
    answer: "The wording check has its own execution session.\n",
  },
  {
    id: "verify_bot_session_work_review",
    prompt: "Open a catalog decision about checkout labels.",
    steps: [{
      text: "Here is the checkout label decision.",
      calls: [{
        name: "openchamber_render",
        arguments: {
          action: "render.page",
          parameters: {
            title: "Checkout label decision",
            awaitAnswer: true,
            ui: [
              "root = Stack([context, choice, submit])",
              'context = Text("The checkout label appears on both the cart and the receipt.")',
              'choice = Choice("label", ["Keep the label", "Use a shorter label"], "Which label should the checkout use?")',
              'submit = Button("Confirm label", "primary", "confirm-label")',
            ].join("\n"),
          },
        },
      }],
    }],
    answer: "The checkout label decision came back to this conversation.\n",
  },
  {
    id: "verify_bot_session_work_reply",
    prompt: "Confirm which work conversation received this message.",
    answer: "This work conversation received your message directly.\n",
  },
  {
    id: "verify_bot_retained_file",
    prompt: '"title":"Check the retained catalog file"',
    steps: [{
      text: "Publishing the project README as context for the investigation.",
      calls: [{ name: "openchamber_render", arguments: { action: "render.page", parameters: { file: "README.md" } } }],
    }],
    answer: JSON.stringify({ summary: "The project README is attached.", plan: "Use the README when reviewing the catalog.", evidence: [] }),
  },
  {
    id: "verify_bot_coordinator_question",
    prompt: '"title":"Check the catalog before correcting"',
    answer: JSON.stringify({
      summary: "The catalog query drops its filter after a refresh.",
      plan: "Confirm what the refreshed query should preserve.",
      evidence: [],
      questions: ["Should the catalog preserve its filter after a refresh?"],
    }),
  },
  {
    id: "verify_bot_retained_proof",
    prompt: "Show the retained bot proof.",
    steps: [{
      text: "Keeping the conversation brief.",
      calls: [{
        name: "openchamber",
        arguments: {
          action: "lead.brief",
          parameters: { brief: "Inspect the sample catalog query and retain the result for this work item." },
        },
      }],
    }, {
      text: "Updating the conversation digest.",
      calls: [{
        name: "openchamber",
        arguments: {
          action: "lead.digest",
          parameters: {
            now: ["The catalog investigation is waiting for its configured identity."],
            news: ["The conversation remains available while execution waits."],
            needsYou: [],
            suggestions: [],
          },
        },
      }],
    }, {
      text: "Showing the measured result.",
      calls: [{
        name: "openchamber_render",
        arguments: {
          action: "render.page",
          parameters: {
            title: "Catalog query proof",
            artifactKind: "evidence",
            ui: 'root = Stack([plot, note])\nplot = Text("![Catalog query](./bot-proof.png)")\nnote = Text("The sample query returns 3 records.")',
          },
        },
      }],
    }],
    answer: "The proof is recorded.\n",
  },
  {
    id: "verify_bot_retained_decision",
    prompt: "Show the retained bot decision.",
    steps: [{
      text: "Showing the alternatives.",
      calls: [{
        name: "openchamber_render",
        arguments: {
          action: "render.page",
          parameters: {
            title: "Catalog query decision",
            artifactKind: "decision",
            awaitAnswer: true,
            html: '<p>Which query should the demonstration keep?</p><button class="oc-button" onclick="openchamber.submit({ query: \'indexed\' }, \'Keep the indexed query\')">Keep the indexed query</button>',
          },
        },
      }],
    }],
    answer: "The visual decision is recorded. Coordinator approval remains separate.\n",
  },
  {
    id: "verify_bot_openui_decision",
    prompt: "Show the retained bot OpenUI decision.",
    steps: [{
      text: "Showing the cache choice.",
      calls: [{
        name: "openchamber_render",
        arguments: {
          action: "render.page",
          parameters: {
            title: "Catalog cache decision",
            artifactKind: "decision",
            awaitAnswer: true,
            ui: 'root = Stack([choice, submit])\nchoice = Choice("cache", ["Enabled", "Disabled"], "Cache")\nsubmit = Button("Keep cache", "primary", "keep-cache")',
          },
        },
      }],
    }],
    answer: "The OpenUI choice is recorded. Coordinator approval remains separate.\n",
  },
  {
    id: "verify_bot_fixed_page",
    prompt: "Show the fixed-only bot page.",
    steps: [{
      text: "Showing the fixed viewport.",
      calls: [{
        name: "openchamber_render",
        arguments: {
          action: "render.page",
          parameters: {
            title: "Fixed viewport proof",
            artifactKind: "evidence",
            html: '<div style="position:fixed;inset:0">Fixed viewport content</div>',
          },
        },
      }],
    }],
    answer: "The fixed viewport page is recorded.\n",
  },
];
