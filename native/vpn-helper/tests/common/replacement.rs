//! Fakes for the two things replacement detection asks of the platform.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use ahrena_vpn_helper::replacement::{ExecutableImage, ProcessExit};

/// Replaced once the flag is set.
pub struct Image(pub Arc<AtomicBool>);

impl ExecutableImage for Image {
    fn is_replaced(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// Counts the requests to exit instead of ending the test process.
pub struct Exits(pub Arc<AtomicUsize>);

impl ProcessExit for Exits {
    fn exit(&self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}
