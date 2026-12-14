/** Public work history, tools and projects from Jake's official résumé PDF. */

export interface Job {
    readonly id: string;
    readonly company: string;
    readonly title: string;
    readonly start: string;
    readonly end: string;
    readonly location?: string;
    readonly achievements: ReadonlyArray<string>;
}

export interface Project {
    readonly id: string;
    readonly name: string;
    readonly summary: string;
    readonly years: string;
    readonly stack: ReadonlyArray<string>;
    readonly highlights: ReadonlyArray<string>;
    /** Host of the matching live app in site content; projects without one are historical or unreleased and get no link. */
    readonly host?: string;
    readonly inDevelopment?: boolean;
}

export const jobs: ReadonlyArray<Job> = [
    {
        id: "verizon",
        company: "Verizon",
        title: "Software Engineer, Testing Automation & Device Intelligence",
        start: "Jan 2025",
        end: "Present",
        location: "Dallas, TX",
        achievements: [
            "Developed and maintained large-scale testing automation systems using JS/TS, Python and n8n workflows to validate call-processing services on real mobile devices.",
            "Built internal developer tools with ADB, REST APIs and analytics dashboards to speed up debugging across 200+ physical devices and network configurations.",
            "Raised the automated test success rate from 60–70% to 90–95% and platform availability from 80% to a 98% SLA, sharply reducing operational overhead.",
            "Worked with software engineering and telecom protocol teams to analyze signaling flows (SIP, VoLTE, IMS), find defects and support fast releases.",
        ],
    },
    {
        id: "perforce",
        company: "Perforce Software",
        title: "Systems Engineer",
        start: "Apr 2021",
        end: "Jan 2025",
        achievements: [
            "Managed global automation labs for Perfecto SaaS, supporting high-scale mobile testing environments.",
            "Built tooling for firmware deployment, remote device control, analytics and environment validation.",
            "Worked across engineering teams to optimize test pipelines and accelerate release cycles.",
            "Improved testing throughput by reducing downtime and streamlining infrastructure processes.",
        ],
    },
];

export const toolkit: ReadonlyArray<{
    readonly heading: string;
    readonly items: ReadonlyArray<string>;
}> = [
    {
        heading: "Languages",
        items: ["TypeScript", "JavaScript", "Python", "Java", "Go", "SQL", "Swift"],
    },
    {
        heading: "Frameworks & runtimes",
        items: ["Next.js", "React", "React Native", "Expo", "Svelte", "Effect-TS", "Node.js"],
    },
    {
        heading: "Platforms & data",
        items: [
            "Cloudflare Workers",
            "Vercel",
            "Docker",
            "GitHub Actions",
            "PostgreSQL",
            "Redis",
            "MongoDB",
            "MinIO",
        ],
    },
];

export const projects: ReadonlyArray<Project> = [
    {
        id: "blocky",
        name: "Blocky",
        summary: "Official Notion integration",
        years: "2025 – Present",
        stack: ["TypeScript", "Next.js", "Effect-TS", "Redis", "PostgreSQL"],
        highlights: [
            "Production-ready embeddable widget editor used by thousands of Notion users.",
            "Passed 2,000 users in 2 months and earned an official listing in Notion’s gallery.",
            "Dynamic configuration schemas, caching and real-time previews.",
        ],
        host: "blocky.so",
    },
    {
        id: "synqup",
        name: "SynqUp",
        summary: "Smart event and calendar sync",
        years: "2025 – Present",
        stack: ["React Native", "Expo", "Google + Outlook APIs"],
        highlights: [
            "Cross-platform app for group planning with auto-synced calendars, social event feeds and trip coordination.",
            "Secure OAuth integrations and event automation to cut manual scheduling.",
        ],
        inDevelopment: true,
    },
    {
        id: "brigade",
        name: "Brigade",
        summary: "Multi-wallet crypto trading platform",
        years: "2024 – 2025",
        stack: ["Node.js", "Telegram Bot", "Solana", "WebSockets"],
        highlights: [
            "Executed $160K+ in trading volume across 8 decentralized protocols with real-time price feeds.",
            "Multi-wallet automation for sub-second trades and synchronized fills.",
            "Analytics and execution through Telegram and a web dashboard for daily active traders.",
        ],
    },
    {
        id: "twisted-fate",
        name: "Twisted Fate",
        summary: "Live esports betting game",
        years: "2021 – 2022",
        stack: ["Java", "Riot API", "Discord Bot"],
        highlights: [
            "Fully automated virtual betting experience for League of Legends.",
            "Served 10,000+ users with persistent ranks, rewards and real-time match tracking.",
        ],
    },
];
