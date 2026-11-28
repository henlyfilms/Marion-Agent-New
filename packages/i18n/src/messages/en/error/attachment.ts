import { defineMessages } from "../../../message";

export const messages = defineMessages("error.attachment", {
  "error.attachment.notFound": "Attachment was not found.",
  "error.attachment.fileTooLarge": "A file exceeds the 100 MB limit.",
  "error.attachment.namedFileTooLarge": "{name} is larger than the 100 MB limit.",
  "error.attachment.emptyFile":
    "{name} is empty or Marion Agent cannot read it. Save the file again, then attach it again.",
  "error.attachment.totalTooLarge": "Attachments exceed the 250 MB total limit.",
  "error.attachment.unavailable": "This file is no longer available.",
  "error.attachment.noApp":
    "No app on this computer opened this file. Download it, then open it from your file manager.",
  "error.attachment.tooMany": "Choose at most {limit} files.",
  "error.attachment.previewTooLarge": "The file exceeds the 100 MB limit.",
  "error.attachment.screenshotUnavailable":
    "This screenshot is no longer in the screenshot folder, or it is larger than 40 MB. Choose another one.",
});
