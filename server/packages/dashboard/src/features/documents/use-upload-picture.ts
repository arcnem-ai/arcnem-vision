import { useServerFn } from "@tanstack/react-start";
import {
	acknowledgeDocumentUpload,
	createDocumentUpload,
} from "@/features/documents/server/document-mutations";

export const PICTURE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;

/** Why a file cannot be added, or null. The API checks again. */
export function whyNotAPicture(file: File) {
	if (!PICTURE_TYPES.includes(file.type)) return "Not a JPG, PNG or WebP";
	if (file.size > MAX_PICTURE_BYTES) return "Larger than 10 MB";
	return file.size === 0 ? "The file is empty" : null;
}

/** Sends one file to the storage and returns its new document. */
export function useUploadPicture() {
	const requestUpload = useServerFn(createDocumentUpload);
	const finalizeUpload = useServerFn(acknowledgeDocumentUpload);

	return async (file: File, projectId: string) => {
		const target = await requestUpload({
			data: {
				projectId,
				contentType: file.type,
				size: file.size,
				fileName: file.name,
			},
		});
		const response = await fetch(target.uploadUrl, {
			method: "PUT",
			headers: { "Content-Type": target.contentType },
			body: file,
		}).catch(() => null);
		if (!response?.ok) {
			throw new Error(
				response
					? `Image upload failed with status ${response.status}.`
					: "The picture could not be sent. Check the connection.",
			);
		}
		const { document } = await finalizeUpload({
			data: { objectKey: target.objectKey },
		});
		return document;
	};
}
