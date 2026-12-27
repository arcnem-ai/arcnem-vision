import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

export default defineConfig({
	// The canonical links, the sitemap and llms.txt take their address from here.
	site: "https://vision-docs.arcnem.ai",
	integrations: [
		starlight({
			title: "Arcnem Vision",
			logo: {
				src: "./src/assets/logo.svg",
			},
			social: [
				{
					icon: "external",
					label: "Arcnem",
					href: "https://arcnem.ai",
				},
				{
					icon: "github",
					label: "GitHub",
					href: "https://github.com/arcnem-ai/arcnem-vision",
				},
			],
			defaultLocale: "root",
			locales: {
				root: {
					label: "English",
					lang: "en",
				},
				ja: {
					label: "日本語",
					lang: "ja",
				},
			},
			sidebar: [
				{
					label: "Start Here",
					translations: { ja: "はじめに" },
					items: [
						{
							label: "Welcome",
							translations: { ja: "ようこそ" },
							link: "/",
						},
						{
							label: "Getting Started",
							translations: { ja: "クイックスタート" },
							slug: "getting-started",
						},
						{
							label: "Architecture",
							translations: { ja: "アーキテクチャ" },
							slug: "architecture",
						},
					],
				},
				{
					label: "Guides",
					translations: { ja: "ガイド" },
					items: [
						{
							label: "Dashboard Workflow Editor",
							translations: { ja: "ダッシュボード ワークフローエディタ" },
							slug: "guides/dashboard-workflow-editor",
						},
						{
							label: "Model Providers",
							translations: { ja: "モデルプロバイダー" },
							slug: "guides/model-providers",
						},
						{
							label: "Decision Nodes",
							translations: { ja: "decisionノード" },
							slug: "guides/decision-nodes",
						},
						{
							label: "OAuth MCP",
							translations: { ja: "OAuth MCP" },
							slug: "guides/oauth-mcp",
						},
						{
							label: "Workflow Webhooks",
							translations: { ja: "ワークフローのWebhook" },
							slug: "guides/workflow-webhooks",
						},
						{
							label: "Deploy on Railway",
							translations: { ja: "Railwayにデプロイ" },
							slug: "guides/deploy-railway",
						},
					],
				},
				{
					label: "Reference",
					translations: { ja: "リファレンス" },
					items: [
						{
							label: "API Examples",
							translations: { ja: "APIの例" },
							slug: "reference/api",
						},
						{
							label: "Commands",
							translations: { ja: "コマンド一覧" },
							slug: "reference/commands",
						},
						{
							label: "Contributing",
							translations: { ja: "コントリビューション" },
							slug: "reference/contributing",
						},
					],
				},
			],
			customCss: ["./src/styles/custom.css"],
		}),
	],
});
