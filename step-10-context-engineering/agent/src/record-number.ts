// A supplier writes its own invoice numbers, and the model writes its own inputs. Only what looks like a record number is shown.
export const recordNumber = (text: string) => (/^[\w./-]{1,40}$/.test(text) ? text : "not a record number");
