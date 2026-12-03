import { useState } from 'react';
import { editedSince, generalMessage } from './formErrors';
import { visibleErrors } from './projectForm';

const NO_SERVER = { errors: {}, values: {}, message: '' };

/**
 * Field errors that appear only after a submit and then follow the form: a
 * fixed field loses its error at once, a server error goes away when its
 * field is edited.
 *
 * `values`: { key: value } of every field; `validate(mode)`: { key: message }.
 *
 *   check(mode)            on submit; true when nothing is wrong
 *   fail(errors, message)  on a failed save (422 field errors and the message)
 *   note(key, message)     a problem known right away (a file that cannot be used)
 *   reset()                back to a form that was never submitted
 *
 * Pass `attempt`, `message` and the errors (see errorList) to ErrorSummary.
 */
export function useSubmitErrors(values, validate = () => ({})) {
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState(undefined);
  const [server, setServer] = useState(NO_SERVER);
  const [notes, setNotes] = useState({});
  const submitted = attempt > 0;

  const errors = {
    ...visibleErrors({
      submitted,
      local: submitted ? validate(mode) : {},
      server: server.errors,
      edited: editedSince(server.values, values),
    }),
    ...notes,
  };

  return {
    attempt,
    errors,
    message: server.message,
    check(nextMode) {
      setAttempt((value) => value + 1);
      setMode(nextMode);
      setServer(NO_SERVER);
      setNotes({});
      return Object.keys(validate(nextMode)).length === 0;
    },
    fail(fieldErrors, message = '') {
      // `values` here are the ones that were sent.
      setServer({ errors: fieldErrors, values, message: generalMessage(message, fieldErrors) });
    },
    note(key, message) {
      setNotes((current) => {
        const { [key]: _old, ...rest } = current;
        return message ? { ...rest, [key]: message } : rest;
      });
    },
    reset() {
      setAttempt(0);
      setServer(NO_SERVER);
      setNotes({});
    },
  };
}
