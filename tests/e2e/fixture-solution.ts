/**
 * The Easy stub fixture's correct solution. The workbench editor starts EMPTY
 * for clean problems — the candidate writes the code — so UI-level tests stand
 * in for the candidate by setting this value directly. Keep in sync with
 * server/llm/stub.ts (EASY.reference_solution).
 */
export const EASY_SOLUTION = `#include <iostream>
using namespace std;

int main() {
    int n;
    if (!(cin >> n)) return 0;
    int count = 0;
    for (int i = 0; i < n; i++) {
        int x;
        cin >> x;
        if (x > 0) {
            count++;
        }
    }
    cout << count << endl;
    return 0;
}
`;