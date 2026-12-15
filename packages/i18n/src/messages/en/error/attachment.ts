import { defineMessages } from "../../../message";

export const messages = defineMessages("error.attachment", {
  "error.attachment.notFound": "Attachment was not found.",
  "error.attachment.fileTooLarge": "A file exceeds the 100 MB limit.",
  "error.attachment.namedFileTooLarge": "{name} is larger than the 100 MB limit.",
  "error.attachment.emptyFile":
    "{name} is empty or Marion Agent cannot read it. Save the file again, then attach it again.",
  "error.attachment.totalTooLarge": "Attachments exceed the 250 MB total limit.",
  "error.attachment.imageNotFound":
    "Marion Agent could not open the image {name}. The file is missing or cannot be read. The message was sent without it.",
  "error.attachment.imageEmpty": "The image {name} is empty. The message was sent without it.",
  "error.attachment.imageUnsupported":
    "{name} is not a PNG, JPEG, GIF, WebP, HEIC, HEIF or AVIF image. The message was sent without it.",
  "error.attachment.imageTooLarge":
    "The image {name} is too large for the model, also after Marion Agent made it smaller. The message was sent without it.",
  "error.attachment.imageConvertFailed":
    "Marion Agent could not convert the image {name} for the model. The message was sent without it. Attach a PNG or JPEG copy.",
  "error.attachment.imageAsFile":
    "The images in this message are too large together. The bot got {name} as a file path, not as a picture.",
  "error.attachment.unavailable": "This file is no longer available.",
  "error.attachment.noApp":
    "No app on this computer opened this file. Download it, then open it from your file manager.",
  "error.attachment.screenshotUnavailable":
    "This screenshot is no longer in the screenshot folder, or it is larger than 40 MB. Choose another one.",
});
