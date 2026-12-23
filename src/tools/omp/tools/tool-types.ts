/** What an engine hands back: content blocks for the model plus structured details for the host. */

export interface TextContent {
	type: "text";
	text: string;
}

export interface ImageContent {
	type: "image";
	/** Base64 without a data-URL prefix. */
	data: string;
	mimeType: string;
}

export interface AgentToolResult<TDetails = unknown> {
	content: Array<TextContent | ImageContent>;
	details?: TDetails;
	isError?: boolean;
}
