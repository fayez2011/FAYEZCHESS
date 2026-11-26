'use strict';

(() => {
    const el = id => document.getElementById(id);
    const localState = structuredClone(gameState);
    const seatKey = 'fayez-chess-seat';
    const colorName = color => color === 'w' ? 'White' : 'Black';
    const opposite = color => color === 'w' ? 'b' : 'w';
    const coordinate = square => ({ row: 8 - Number(square[1]), col: square.charCodeAt(0) - 97 });
    const squareName = ({ row, col }) => 'abcdefgh'[col] + (8 - row);
    let seat;
    try { seat = JSON.parse(sessionStorage.getItem(seatKey)); } catch {}
    let state;
    let socket;
    let loading;
    let clock;
    let pending = false;
    let joining = false;
    let animation;
    let view = 'menu';

    function message(text = '') {
        el(view === 'match' ? 'onlineMatchMessage' : 'onlineLobbyMessage').textContent = text;
    }

    function saveSeat(value) {
        seat = value;
        try {
            if (value) sessionStorage.setItem(seatKey, JSON.stringify(value));
            else sessionStorage.removeItem(seatKey);
        } catch {}
    }

    function mode(join) {
        joining = join;
        el('onlineCreateTab').setAttribute('aria-pressed', String(!join));
        el('onlineJoinTab').setAttribute('aria-pressed', String(join));
        el('onlineHost').hidden = join;
        el('onlineCodeField').hidden = !join;
        el('onlineCode').disabled = !join;
        el('onlineCode').required = join;
        el('onlineSubmit').textContent = join ? 'Join Room' : 'Create Room';
        message();
    }

    function showLobby() {
        view = 'lobby';
        el('lobby').hidden = true;
        el('onlineLobby').hidden = false;
        el('onlineSetup').hidden = Boolean(seat);
        el('onlineWaiting').hidden = !state || state.started;
    }

    function clearRoom() {
        if (view === 'match') gameState = structuredClone(localState);
        saveSeat(null);
        state = null;
        clock = null;
        pending = false;
        clearTimeout(animation);
        closeModal();
        el('promotionModal').classList.remove('active');
        pendingPromotion = null;
        el('gameArea').classList.remove('active', 'online-board');
        el('onlineMatch').hidden = true;
        el('gameOverModal').querySelector('.analysis-section').hidden = false;
        el('onlineSubmit').disabled = false;
        const url = new URL(location.href);
        url.searchParams.delete('room');
        history.replaceState(null, '', url);
        showLobby();
    }

    function send(event, data, callback) {
        if (!socket?.connected) {
            callback('Connecting to the server. Try again in a moment.');
            return;
        }
        socket.timeout(7000).emit(event, data, (error, result) => {
            callback(error ? 'The server did not respond. Reconnecting…' : result?.error, result, Boolean(error));
            if (error && socket.connected) socket.disconnect().connect();
        });
    }

    function resume() {
        if (!seat) return message();
        send('resume', seat, (error, result, timedOut) => {
            if (timedOut) return message(error);
            if (!error) return message();
            clearRoom();
            message(error);
        });
    }

    async function connect() {
        if (!loading) loading = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = '/socket.io/socket.io.js';
            script.onload = resolve;
            script.onerror = () => {
                script.remove();
                loading = null;
                reject(new Error('Online multiplayer requires the Fayez Chess multiplayer server.'));
            };
            document.head.append(script);
        });
        await loading;
        if (!socket) {
            socket = window.io();
            socket.on('connect', resume);
            socket.on('connect_error', () => message('Connecting to the multiplayer server…'));
            socket.on('disconnect', () => {
                if (view !== 'menu' && seat) message('Connection lost. Reconnecting…');
                pending = false;
            });
            socket.on('seat-replaced', () => {
                clearRoom();
                message('This seat was opened in another tab.');
            });
            socket.on('state', render);
            socket.on('clock', value => {
                if (state?.code === value.code && state.round === value.round && state.history.length === value.ply) {
                    setClock(value);
                }
            });
        }
        return socket;
    }

    function setClock(value) {
        clock = { times: value.times, running: value.running, received: performance.now() };
        paintClock();
    }

    function paintClock() {
        if (!clock || view !== 'match') return;
        const elapsed = performance.now() - clock.received;
        const time = color => state.control === 'unlimited' ? Infinity :
            Math.max(0, clock.times[color] - (clock.running === color ? elapsed : 0)) / 1000;
        gameState.whiteTime = time('w');
        gameState.blackTime = time('b');
        updateTimerDisplay();
    }

    function render(next) {
        if (!seat || seat.code !== next.code) return;
        const previous = state;
        state = next;
        pending = false;
        message();
        if (!next.started) {
            showLobby();
            el('onlineRoomCode').value = next.code;
            const time = [...el('onlineTime').options].find(option => option.value === next.control);
            el('onlineWaitingDetails').textContent = colorName(next.color) + ' · ' + time.textContent;
            return;
        }
        const newRound = previous?.round !== next.round;
        const newPosition = newRound || previous?.history.length !== next.history.length;
        if (newRound) {
            clearTimeout(animation);
            closeModal();
            gameState.isFlipped = next.color === 'b';
            gameState.autoFlip = false;
            gameState.evaluations = [0];
        }
        view = 'match';
        el('onlineLobby').hidden = true;
        el('gameArea').classList.add('active', 'online-board');
        el('onlineMatch').hidden = false;
        el('gameOverModal').querySelector('.analysis-section').hidden = true;
        gameState.board = next.board;
        gameState.currentTurn = colorName(next.turn).toLowerCase();
        gameState.whiteName = next.players.w.name;
        gameState.blackName = next.players.b.name;
        gameState.isGameOver = Boolean(next.result);

        const opponent = next.players[opposite(next.color)];
        el('onlineOpponent').textContent = opponent.name + (opponent.left ? ' left the room' :
            opponent.connected ? ' is connected' : ' disconnected · waiting to reconnect');
        el('onlineResign').hidden = Boolean(next.result);
        el('onlineOffer').hidden = Boolean(next.result || next.offer);
        el('onlineAccept').hidden = el('onlineDecline').hidden = next.offer !== opposite(next.color);
        el('onlineRematch').hidden = !next.result || opponent.left;
        el('onlineRematch').disabled = !opponent.connected || next.rematch.includes(next.color);
        if (next.offer === next.color) message('Draw offer sent.');
        if (next.rematch.includes(next.color)) message('Waiting for your opponent to accept the rematch.');
        if (next.rematch.includes(opposite(next.color))) message('Your opponent wants a rematch.');
        if (previous?.offer === next.color && !next.offer && !next.result) message('Draw offer ended.');

        if (newPosition || next.result) {
            pendingPromotion = null;
            el('promotionModal').classList.remove('active');
            gameState.selectedSquare = null;
            gameState.legalMoves = [];
            gameState.highlights = [];
            gameState.arrows = [];
        }
        if (newPosition) {
            gameState.moveHistory = next.history.map(move => ({
                notation: move.san, from: coordinate(move.from), to: coordinate(move.to),
                piece: move.color === 'w' ? move.piece.toUpperCase() : move.piece,
                evaluation: 0,
            }));
            gameState.lastMove = gameState.moveHistory.at(-1) || null;
            gameState.whiteCaptured = next.history.filter(move => move.color === 'w' && move.captured).map(move => move.captured);
            gameState.blackCaptured = next.history.filter(move => move.color === 'b' && move.captured).map(move => move.captured.toUpperCase());
            updateEvalBar(calculateEvaluation());
            updateMoveList();
            if (!newRound) {
                const last = next.history.at(-1);
                if (last.flags.includes('e')) playEnPassantAnimation();
                else playSound(last.captured ? 'capture' : 'move');
                if (next.check && !next.result) playSound('check');
            }
        }
        setClock(next);
        updatePlayerInfoPositions();
        updateCapturedPieces();
        updateStatus();
        if (next.result) {
            const { winner, reason } = next.result;
            const label = winner ? colorName(winner) + ' wins' : 'Draw';
            el('statusBar').textContent = label + ' · ' + reason;
            if (!previous?.result) {
                const show = () => {
                    showGameOver(winner ? colorName(winner).toLowerCase() : 'draw', reason);
                    el('gameOverModal').querySelector('[onclick="requestRematch()"]').disabled = !opponent.connected;
                };
                if (reason === 'Checkmate' && !newRound) {
                    playCheckmateAnimation(colorName(winner).toLowerCase());
                    animation = setTimeout(show, 4000);
                } else show();
            }
            el('gameOverModal').querySelector('[onclick="requestRematch()"]').disabled =
                !opponent.connected || next.rematch.includes(next.color);
        }
        renderBoard();
        drawArrows();
    }

    function action(actionName) {
        if (!state) return;
        if (actionName === 'resign' && !window.confirm('Resign this match?')) return;
        send('action', { action: actionName, round: state.round }, error => {
            if (error) return message(error);
            if (actionName === 'leave') clearRoom();
            if (actionName === 'rematch') closeModal();
        });
    }

    window.onlineChess = {
        active: () => view === 'match',
        canMove: () => socket?.connected && !pending && !state?.result && state?.turn === state?.color,
        check: color => state?.check && color === colorName(state.turn).toLowerCase(),
        legal: (row, col) => state.legal.filter(move => move.from === squareName({ row, col }))
            .map(move => coordinate(move.to)),
        move(from, to, promotion) {
            if (!this.canMove()) return;
            const source = squareName(from);
            const target = squareName(to);
            const options = state.legal.filter(move => move.from === source && move.to === target);
            if (!options.length) return;
            if (options[0].promotion && !promotion) {
                showPromotionDialog(from, to, state.color === 'w');
                return;
            }
            pending = true;
            send('move', { from: source, to: target, promotion: promotion?.toLowerCase(),
                round: state.round, ply: state.history.length }, error => {
                if (!error) return;
                pending = false;
                message(error);
            });
        },
        action,
    };

    async function copy(text) {
        try {
            await navigator.clipboard.writeText(text);
            message('Copied.');
        } catch {
            window.prompt('Copy this text', text);
        }
    }

    el('onlineOpen').onclick = () => { showLobby(); mode(false); };
    el('onlineBack').onclick = () => {
        view = 'menu';
        el('lobby').hidden = false;
        el('onlineLobby').hidden = true;
    };
    el('onlineCreateTab').onclick = () => mode(false);
    el('onlineJoinTab').onclick = () => mode(true);
    el('onlineForm').onsubmit = async event => {
        event.preventDefault();
        const eventName = joining ? 'join' : 'create';
        const data = {
            name: el('onlineName').value.trim(),
            code: el('onlineCode').value.trim().toUpperCase(),
            color: el('onlineColor').value, control: el('onlineTime').value,
        };
        el('onlineSubmit').disabled = true;
        message('Connecting to the multiplayer server…');
        try {
            const connection = await connect();
            if (!connection.connected) {
                await new Promise((resolve, reject) => {
                    const onConnect = () => { clearTimeout(timeout); resolve(); };
                    const timeout = setTimeout(() => {
                        connection.off('connect', onConnect);
                        reject(new Error('Could not connect. Try again shortly.'));
                    }, 12000);
                    connection.once('connect', onConnect);
                });
            }
            send(eventName, data, (error, result) => {
                el('onlineSubmit').disabled = false;
                if (error) return message(error);
                saveSeat(result);
            });
        } catch (error) {
            el('onlineSubmit').disabled = false;
            message(error.message);
        }
    };

    el('onlineCopyCode').onclick = () => copy(state.code);
    el('onlineCopyLink').onclick = () => {
        const url = new URL(location.href);
        url.searchParams.set('room', state.code);
        copy(url.href);
    };
    for (const [button, name] of Object.entries({
        LeaveLobby: 'leave', LeaveMatch: 'leave', Resign: 'resign', Offer: 'offer',
        Accept: 'accept', Decline: 'decline', Rematch: 'rematch',
    })) el('online' + button).onclick = () => action(name);
    setInterval(paintClock, 150);
    const invitation = new URL(location.href).searchParams.get('room');
    if (invitation || seat) {
        showLobby();
        mode(Boolean(invitation));
        el('onlineCode').value = invitation?.toUpperCase().slice(0, 6) || '';
    }
    if (seat) {
        message('Reconnecting to your room…');
        connect().catch(error => { clearRoom(); message(error.message); });
    }
})();
