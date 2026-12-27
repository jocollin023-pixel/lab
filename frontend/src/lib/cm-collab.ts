import { EditorState } from '@codemirror/state';
import { highlightSpecialChars } from '@codemirror/view';

/**
 * Extensions every CodeMirror editor bound to a shared Y.Text needs.
 *
 * CodeMirror normally treats "\r\n" (and a lone "\r") as one line break, so for a file with Windows line
 * endings its document is shorter than the Y.Text. y-codemirror maps positions one to one, so every edit
 * then lands in the wrong place, and the editor's "the initial value differs from the document" correction
 * replaces the whole text — which duplicated the file for everyone. Splitting lines only on "\n" keeps the
 * editor's text identical to the shared text; the "\r" characters stay in the file and are not drawn.
 */
export const sharedTextExtensions = [
  EditorState.lineSeparator.of('\n'),
  // the default special-character set without "\r" (\u000d)
  highlightSpecialChars({
    specialChars:
      /[\u0000-\u0008\u000a-\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028\u2029\u202d\u202e\u2066\u2067\u2069\ufeff\ufff9-\ufffc]/g,
  }),
];
